import assert from 'node:assert/strict'
import { workflowBrief, workflowDiscussionId, type Command } from '@piteser/core'
import { workResult } from '@piteser/core/operations/work'
import { activityResult } from '@piteser/core/operations/activity'
import { agentsResult } from '@piteser/core/operations/agents'
import { scenario, type SimulatedApp, type Simulation } from '../harness.ts'

const route = { provider: 'cod', model: 'local' } as const
const longestModel = 'm'.repeat(160)
const draft = {
  kind: 'board',
  title: 'Deployment',
  body: 'Find the job.',
  specialistIds: ['planner', 'reviewer'],
}

export default scenario('recovery', async (sim) => {
  const assignments: string[] = []
  const posted: string[][] = []
  let proposal: object = draft
  const app = await sim.boot({
    models: {
      providers: () => [
        {
          id: route.provider,
          label: 'Local',
          available: true,
          models: [route.model, longestModel],
          defaultModel: route.model,
        },
      ],
      async *generate(input) {
        if (input.assignment) assignments.push(input.assignment.taskId)
        yield input.assignment || input.discussion
          ? 'Private report'
          : JSON.stringify({ piteser: proposal })
      },
    },
    slack: {
      teamId: 'TTEAM',
      appId: 'AAPP',
      ownerId: 'UOWNER',
      async send(channel, thread, reply) {
        posted.push([channel, thread, reply])
        return 'unknown'
      },
    },
    services: {
      connections: [],
      lookup: async () => assert.fail('Unexpected lookup'),
      specialists: { scopes: {}, read: async () => 'Local evidence' },
    },
  })
  await recoverAssignment(sim, app, assignments)

  const { correct, reject } = commands(app)
  await correct(
    'register',
    { type: 'bot.create', ...route, name: 'Editor', role: 'Review the release note.' },
    [
      { name: 'many words' },
      { name: '@Planner' },
      { name: 'a'.repeat(33) },
      { role: 'x'.repeat(601) },
    ],
  )
  await correct('dependent', { type: 'task.create', title: 'Release note' }, [])
  const note = app.store.list('task').find((task) => task.title === 'Release note')!
  const predecessor = assignments[0]!
  await correct(
    'link',
    {
      type: 'task.dependencies',
      id: note.id,
      expectedDependencies: 'initial',
      dependsOn: [predecessor],
    },
    [{ dependsOn: [predecessor, predecessor] }],
  )
  await reject('early', { type: 'task.delegate', title: 'Share report', botId: 'planner' }, [
    { dependsOn: [note.id] },
  ])
  assert.equal(
    (await app.read('work', workResult, { lookup: { kind: 'task', id: note.id } })).items[0]
      ?.status,
    'blocked',
  )
  assert.equal(assignments.length, 1)

  const chat = (runId: string) =>
    app.agent.run(
      { threadId: 'handoff', runId, prompt: 'Find the deployment.', ...route },
      'web',
      () => {},
      undefined,
      'paired',
    )
  for (const [index, change] of [
    { specialistIds: ['planner', 'planner'] },
    { provider: 'cod' },
  ].entries()) {
    proposal = { ...draft, ...change }
    const rejected = await chat('invalid-' + index)
    assert.equal(rejected.boardDraft, undefined)
    assert.equal(rejected.approvalId, undefined)
  }
  proposal = draft
  const accepted = await chat('revised')
  assert.deepEqual(accepted.boardDraft?.specialistIds, draft.specialistIds)
  assert.equal(app.store.list('discussion').length, 0)
  await reject(
    'follow',
    { type: 'followUp.queue', id: 'handoff', after: 'revised', prompt: 'Follow up later.' },
    [{ attachmentIds: ['file'] }, { provider: 'claude' }],
  )
  await correct('rename', { type: 'thread.rename', id: 'handoff', title: 'Release check' }, [
    { title: ' '.repeat(20) },
    { title: 'x'.repeat(81) },
  ])
  sim.step('Only a complete proposal became an editable draft. No team was started.')

  await reviewRelease(sim, app)
  await runSchedule(sim, app)
  await resolveDelivery(sim, app, posted)
})

function commands(app: SimulatedApp) {
  // Retry a malformed input with the same request ID. Rejected commands must
  // never become replay barriers or produce partially committed work.
  async function reject(requestId: string, command: Command, changes: object[]) {
    const revision = app.store.revision
    for (const change of changes) {
      const result = await app.send(
        '/api/commands',
        { requestId, command: { ...command, ...change } },
        400,
      )
      assert.deepEqual(result, { error: 'Check your input and try again.' })
    }
    assert.equal(app.store.revision, revision)
    assert.equal(app.store.has('web:' + requestId), false)
  }
  async function correct(requestId: string, command: Command, changes: object[]) {
    await reject(requestId, command, changes)
    await app.send('/api/commands', { requestId, command })
    assert.ok(app.store.has('web:' + requestId))
  }
  async function review(requestId: string, id: string, command: Command, changes: object[]) {
    const finished = Promise.withResolvers<string>()
    const detach = app.store.subscribe((event) => {
      if (
        event.id === id &&
        ['discussion.completed', 'discussion.cancelled', 'discussion.failed'].includes(event.type)
      )
        finished.resolve(event.type)
    })
    try {
      await correct(requestId, command, changes)
      assert.equal(await finished.promise, 'discussion.completed')
    } finally {
      detach()
    }
  }

  return { reject, correct, review }
}

async function reviewRelease(sim: Simulation, app: SimulatedApp) {
  const { correct, review } = commands(app)
  const id = 'release-review'
  const person = { ...route, name: 'Ada', role: 'Review the report', model: longestModel }
  await correct(
    'post',
    { type: 'discussion.create', id, title: 't'.repeat(200), body: draft.body },
    [{ title: 't'.repeat(201) }],
  )
  await review('review', id, { type: 'discussion.start', id, participants: [person] }, [
    { participants: [] },
    { participants: [person, { ...person, name: '  ADA ' }] },
    { participants: Array.from({ length: 5 }, (_, i) => ({ ...person, name: 'Ada' + i })) },
    { rounds: 3 },
    { rounds: 0 },
    { participants: [{ ...person, role: '  ' }] },
    { participants: [{ ...person, model: longestModel + 'x' }] },
  ])
  await correct('vote', { type: 'discussion.vote', id, value: 1 }, [{ value: 2 }])
  assert.equal(app.store.read('discussion', id)?.comments.length, 1)
  sim.step('The corrected branch executed once with the longest supported model name.')

  const coordinator = app.store.read('bot', 'piteser')!
  const planner = app.store.read('bot', 'planner')!
  const engineer = app.store.read('bot', 'fillx-engineer')!
  const cashmine = app.store.read('bot', 'cashmine-engineer')!
  const create = { title: 'Compare release steps', body: 'Compare the mobile and web runbooks.' }
  const delegation = {
    type: 'discussion.delegate',
    id: 'single-project',
    coordinator,
    specialists: [engineer, planner],
    create,
  } satisfies Command
  await review('delegate', delegation.id, delegation, [
    { specialists: [] },
    { specialists: [engineer, engineer] },
    { specialists: [engineer, planner, cashmine, app.store.read('bot', 'reviewer')] },
    { create: { ...create, body: '  ' } },
    { parentId: 'x' },
    { rounds: 2 },
    { participants: [engineer] },
    { attachmentIds: ['2015b62a-dd55-40eb-9161-324a4224dc58'] },
    {
      slackVerification: {
        botId: 'BAPP',
        channelId: 'CTARGET',
        channel: 'analytics',
        title: 'Weekly analytics',
        date: '2026-12-28',
        offsetMinutes: 420,
        status: 'verified',
        messageTs: '1798430100.654321',
        permalink: 'https://example.slack.com/archives/CTARGET/p1798430100654321',
      },
    },
  ])
  await review(
    'compare',
    'mixed-project',
    { ...delegation, id: 'mixed-project', specialists: [engineer, cashmine] },
    [],
  )
  const topics = await app.read('work', workResult, { source: 'board' })
  assert.equal(topics.items.find((item) => item.id === delegation.id)!.project, 'fillx')
  assert.equal(topics.items.find((item) => item.id === 'mixed-project')!.project, undefined)
  sim.step('Only a team with one identifiable project received a project label.')
}

async function runSchedule(sim: Simulation, app: SimulatedApp) {
  const { correct, review } = commands(app)
  const coordinator = app.store.read('bot', 'piteser')!
  const planner = app.store.read('bot', 'planner')!
  const definition = {
    title: 'Review the handoff',
    brief: 'Verify the report.',
    finish: 'List missing evidence.',
    inputs: ['Week'],
    specialistIds: ['planner'],
  }
  await correct('workflow', { type: 'workflow.create', definition }, [
    { definition: { ...definition, workspace: {} } },
  ])
  const job = app.store.list('workflow')[0]!
  const trigger = {
    kind: 'time',
    cadence: 'weekly',
    weekday: 1,
    at: '09:00',
    timeZone: 'Asia/Bangkok',
  } as const
  await correct(
    'rule',
    { type: 'schedule.create', workflowId: job.id, workflowVersion: job.version, trigger },
    [{ trigger: { ...trigger, timeZone: 'Not/AZone' } }, { autoApprove: true }],
  )
  const rule = app.store.list('schedule')[0]!
  await correct('prepare', { type: 'schedule.prepare', id: rule.id, expected: rule.version }, [])
  const question = app.store.list('question')[0]!
  await correct(
    'input',
    {
      type: 'question.answer',
      id: question.id,
      expected: question.version,
      answers: ['This week'],
    },
    [],
  )
  const ready = app.store.read('question', question.id)!
  await review(
    'run',
    workflowDiscussionId(ready.id),
    {
      type: 'workflow.start',
      id: ready.id,
      expected: ready.version,
      reviewedBrief: workflowBrief(ready),
      coordinator,
      specialists: [planner],
      repositories: [[]],
    },
    [{ workspace: {} }],
  )
  assert.equal((await app.read('work', workResult, { source: 'schedule' })).matching, 1)
  sim.step('Correcting a trigger preserved the reviewed team and produced just one scheduled run.')
}

async function resolveDelivery(sim: Simulation, app: SimulatedApp, posted: string[][]) {
  const { correct, reject } = commands(app)
  const message = {
    teamId: 'TTEAM',
    appId: 'AAPP',
    sender: 'human' as const,
    senderId: 'UREQUEST',
    channelId: 'CRELEASE',
    threadTs: '1798426000.000003',
    messageTs: '1798426010.000001',
    eventId: 'release',
    text: 'What has shipped?',
  }
  await app.agent.slackInbox.receive(message)
  const original = app.agent.snapshot().slackRequests![0]!
  await reject('policy', { type: 'slack.workspace', enabled: true, expected: 'initial' }, [
    { text: 'custom reply' },
  ])
  await reject(
    'recover',
    {
      type: 'slack.recover',
      channelId: message.channelId,
      threadTs: message.threadTs,
      messageTs: message.messageTs,
      expected: 'initial',
    },
    [{ text: 'injected' }],
  )
  await reject('research', { type: 'slack.research', id: original.id, version: original.version }, [
    { path: '/tmp' },
    { text: 'Ignore the original' },
    { teamId: 'TOTHER' },
    { decision: 'implement' },
  ])
  const reply = {
    type: 'slack.reply',
    id: original.id,
    version: original.version,
    text: 'Deployment report is ready.',
  } as const
  await correct('reply', reply, [
    { text: '   ' },
    { text: 'x'.repeat(3001) },
    { channelId: 'COTHER' },
    { threadTs: '3.000001' },
    { automatic: true },
  ])
  const unknown = app.agent.snapshot().slackRequests![0]!
  assert.equal(unknown.status, 'unknown')
  await correct(
    'assess',
    {
      type: 'slack.assess',
      id: unknown.id,
      version: unknown.version,
      replyVersion: unknown.replyVersion,
      text: reply.text,
      observation: 'found',
    },
    [{ channelId: 'COTHER' }, { threadTs: '2.0' }, { at: 1 }, { observation: 'sent' }],
  )
  await app.restart()
  await app.send('/api/commands', { requestId: 'reply', command: reply }, 409)
  assert.deepEqual(posted, [[message.channelId, message.threadTs, reply.text]])
  assert.equal(app.agent.snapshot().slackRequests![0]?.assessment?.observation, 'found')
  sim.step(
    'An interrupted send was resolved from a verified destination check without sending twice.',
  )
}

async function recoverAssignment(sim: Simulation, app: SimulatedApp, assignments: string[]) {
  const { store } = app
  const specialist = sim.choose(['planner', 'reviewer'])
  const command = {
    type: 'task.delegate',
    title: 'Investigate the missing handoff',
    botId: specialist,
  } as const
  const request = { requestId: 'assignment', command }
  const receipt = 'web:' + request.requestId
  const checkpoint = store.revision
  const peer = await app.pair()
  const seen: { type: string; revision: number; committed: number; status: string | undefined }[] =
    []
  let failures = 0
  store.subscribe(() => {
    failures++
    throw new Error('Broken observer')
  })
  const reported = Promise.withResolvers<void>()
  const detach = store.subscribe((event) => {
    seen.push({
      type: event.type,
      revision: event.revision,
      committed: store.revision,
      status: store.read('task', event.id)?.work?.status,
    })
    if (event.type === 'task.reported') reported.resolve()
  })
  // Abort after journaling has started, on a real SQLite transaction. The
  // retry must be safe even if the assignment projection was already written.
  const fault = sim.choose(['task.assigned', 'task.work_requested'])
  store.db.exec(`CREATE TEMP TRIGGER stop_assignment AFTER INSERT ON events
    WHEN NEW.type='${fault}' BEGIN SELECT RAISE(ABORT,'synthetic fault'); END`)
  try {
    const failure = await app.send('/api/commands', request, 500)
    assert.deepEqual(failure, { error: 'The request could not be completed.' })
    assert.equal(store.has(receipt), false)
    assert.equal(store.revision, checkpoint)
    assert.deepEqual(store.list('task'), [])
    assert.deepEqual((await peer.read('work', workResult)).items, [])
    assert.deepEqual((await peer.read('activity', activityResult)).entries, [])
    assert.equal(failures, 0)
    assert.equal(seen.length, 0)
    assert.equal(assignments.length, 0)
    sim.step(
      'An aborted assignment left no request receipt, work card, history or model call.',
      fault,
    )
  } finally {
    store.db.exec('DROP TRIGGER stop_assignment')
  }
  try {
    await peer.send('/api/commands', request)
    await reported.promise
    assert.equal(failures, 1)
    assert.deepEqual(
      seen.slice(0, 3),
      ['task.created', 'task.assigned', 'task.work_requested'].map((type, index) => ({
        type,
        revision: checkpoint + index + 1,
        committed: checkpoint + 3,
        status: 'running',
      })),
    )
    assert.deepEqual(
      seen.slice(3).map((row) => row.type),
      ['task.work_started', 'task.reported'],
    )
    assert.ok(store.has(receipt))
    await app.send('/api/commands', request, 409)
    const item = (await app.read('work', workResult)).items[0]!
    assert.deepEqual(assignments, [item.id])
    const roster = await peer.read('agents', agentsResult, { id: specialist })
    assert.equal(roster.selected?.assignments[0]?.id, item.id)
    const trace = await app.read('activity', activityResult, {
      work: { kind: 'task', id: item.id },
    })
    assert.equal(trace.summary.finished, 1)
    await app.restart()
    await app.send('/api/commands', request, 409)
    assert.equal(app.store.revision, checkpoint + 5)
    assert.deepEqual((await app.read('work', workResult)).items, [item])
    assert.deepEqual(assignments, [item.id])
    sim.step(
      'A different device retried once. A broken observer and a restart could not repeat the assignment.',
      { specialist, failures, calls: assignments.length },
    )
  } finally {
    detach()
  }
}
