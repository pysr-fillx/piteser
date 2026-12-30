import assert from 'node:assert/strict'
import {
  brief,
  inboxKey,
  inboxTarget,
  workflowBrief,
  workflowDiscussionId,
  type Command,
  type SlackMention,
} from '@piteser/core'
import {
  workPageSize,
  workResult,
  type WorkQuery,
  type WorkRef,
} from '@piteser/core/operations/work'
import { scenario } from '../harness.ts'

export default scenario('work', async (sim) => {
  const account = { teamId: 'TONE', appId: 'AONE', ownerId: 'UOWNER' }
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let sends = 0
  const app = await sim.boot({
    channels: { slack: true, telegram: true },
    slack: {
      ...account,
      async send() {
        return ++sends === 1 ? 'sent' : 'unknown'
      },
    },
    models: {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['local'], defaultModel: 'local' },
      ],
      async *generate(context) {
        if (context.assignment) {
          started.resolve()
          await release.promise
          yield 'Private report content'
        } else if (context.runId === 'request' || context.runId === 'pending') {
          yield '{"piteser":{"kind":"task","title":"Audit the job"}}'
        } else yield 'Private reply content'
      },
    },
  })
  let sequence = 0
  const dispatch = (cmd: Command) =>
    app.agent.dispatch('command-' + ++sequence, cmd, 'web', 'paired')
  const read = (input: WorkQuery = {}) => app.read('work', workResult, input)
  async function item(kind: WorkRef['kind'], id: string) {
    const { items } = await read({ lookup: { kind, id } })
    assert.equal(items.length, 1)
    return items[0]!
  }
  const specialist = app.store.read('bot', sim.choose(['planner', 'reviewer']))!
  const channel = sim.choose(['slack', 'telegram'] as const)
  const team = { specialists: [specialist], coordinator: app.store.read('bot', 'piteser')! }
  // Synchronize with the durable terminal event, independent of model timing.
  async function finishBoard(id: string, cmd: Command) {
    const finished = Promise.withResolvers<string>()
    const detach = app.store.subscribe((event) => {
      if (
        event.id === id &&
        ['discussion.completed', 'discussion.failed', 'discussion.cancelled'].includes(event.type)
      )
        finished.resolve(event.type)
    })
    try {
      await dispatch(cmd)
      assert.equal(await finished.promise, 'discussion.completed')
    } finally {
      detach()
    }
  }
  const chat = (runId: string) =>
    app.agent.run(
      {
        threadId: 'private-chat',
        runId,
        provider: 'cod',
        model: 'local',
        prompt: 'Check the job',
      },
      'web',
      () => {},
      undefined,
      'paired',
    )
  await chat('request')
  assert.equal((await item('thread', 'private-chat')).status, 'review')
  const action = app.store.list('approval')[0]!
  await dispatch({ type: 'approval.decide', id: action.id, approve: true })
  const original = await item('thread', 'private-chat')
  assert.equal(original.kind, 'task')
  assert.equal(original.intake?.entry, 'request')
  assert.equal((await read()).total, 1)
  await chat('another')
  assert.equal((await item('thread', 'private-chat')).kind, 'thread')
  assert.equal((await read()).total, 2)
  assert.equal((await item('task', original.id)).intake?.entry, 'request')
  await chat('pending')
  await chat('more')
  const pendingAction = await item('thread', 'private-chat')
  assert.equal(pendingAction.status, 'review')
  assert.equal(pendingAction.intake?.entry, 'pending')
  sim.step('Chat handoff resolves once and later turns retain pending decisions')

  await dispatch({
    type: 'task.create',
    title: 'Summarize the audit',
    botId: specialist.id,
    dependsOn: [original.id],
  })
  const child = app.store.list('task').find((task) => task.id !== original.id)!
  const blocked = await item('task', child.id)
  assert.equal(blocked.status, 'blocked')
  assert.deepEqual(blocked.prerequisites, [{ id: original.id, title: original.title, done: false }])
  await dispatch({ type: 'task.set', id: original.id, done: true })
  assert.equal((await item('task', child.id)).status, 'ready')
  const run = app.agent.dispatch('run', { type: 'task.run', id: child.id }, channel)
  try {
    await Promise.race([started.promise, run])
    const active = await read({ agent: specialist.id, status: 'active' })
    assert.deepEqual(
      active.items.map((work) => work.id),
      [child.id],
    )
  } finally {
    release.resolve()
    await run
  }
  assert.equal((await item('task', child.id)).status, 'review')
  await dispatch({
    type: 'task.set',
    id: child.id,
    expectedDependencies: child.dependencyVersion,
    done: true,
  })
  assert.equal((await item('task', child.id)).status, 'completed')
  sim.step('Dependency releases the assignment and only the owner closes it', {
    agent: specialist.id,
    channel,
  })

  const origin = String(Math.floor(sim.now() / 1000))
  const root = origin + '.000001'
  const event: SlackMention = {
    teamId: account.teamId,
    appId: account.appId,
    channelId: 'CREPORTS',
    threadTs: root,
    messageTs: root,
    sender: 'human',
    senderId: 'UMAYA',
    text: 'Investigate this weekly report.',
    eventId: 'first',
  }
  await app.agent.slackInbox.receive(event)
  await app.agent.slackInbox.receive(event)
  const [request] = app.agent.snapshot().slackRequests!
  assert.ok(request)
  const boardId = 'brief-' + request.id
  await finishBoard(boardId, {
    type: 'discussion.delegate',
    id: boardId,
    ...team,
    create: {
      title: 'Weekly report',
      body: 'Sensitive discussion body',
    },
  })
  await dispatch({
    type: 'slack.reply',
    id: request.id,
    version: request.version,
    text: 'Acknowledged',
  })
  const shared = await item('discussion', boardId)
  assert.equal(shared.kind, 'slack')
  assert.equal(shared.id, request.id)
  assert.equal(shared.status, 'review')
  assert.deepEqual(
    shared.agents.map((agent) => agent.id),
    ['piteser', specialist.id],
  )
  const inbox = brief(app.agent.snapshot(), sim.now())
  const pending = inbox.decisions.find(
    (entry) => entry.kind === 'mention' && entry.value.id === request.id,
  )
  assert.ok(pending?.kind === 'mention' && pending.assignment)
  const { expected } = inboxTarget(pending, inbox.records.get(inboxKey(pending)))
  await dispatch({
    type: 'inbox.review',
    kind: 'mention',
    id: request.id,
    runId: pending.assignment.id,
    expected,
  })
  assert.equal((await item('slack', request.id)).status, 'completed')
  const second = {
    ...event,
    eventId: 'second',
    messageTs: origin + '.000002',
    text: 'Separate question in the same thread',
  }
  await app.agent.slackInbox.receive(second)
  const next = app.agent.snapshot().slackRequests!.find((record) => record.id !== request.id)!
  await dispatch({ type: 'slack.reply', id: next.id, version: next.version, text: 'Second answer' })
  await app.agent.slackInbox.receive(second)
  const unknown = await item('slack', next.id)
  assert.equal(unknown.status, 'blocked')
  assert.doesNotMatch(JSON.stringify(unknown), /Confirmed by Slack/)
  assert.equal((await read({ source: 'slack' })).matching, 2)
  assert.equal(sends, 2)
  sim.step('Replies and private review are independent and uncertain delivery is not retried', {
    sends,
  })

  await dispatch({
    type: 'workflow.create',
    definition: {
      title: 'Daily check',
      brief: 'Audit the daily job.',
      finish: 'Report on its status.',
      inputs: [],
      specialistIds: [specialist.id],
    },
  })
  const workflow = app.store.list('workflow')[0]!
  await dispatch({
    type: 'schedule.create',
    workflowId: workflow.id,
    workflowVersion: workflow.version,
    trigger: { kind: 'time', cadence: 'daily', timeZone: 'Asia/Bangkok', at: '09:01', weekday: 1 },
  })
  await sim.advance(60000)
  const schedule = app.store.list('schedule')[0]!
  assert.equal(schedule.history[0]?.outcome, 'prepared')
  await dispatch({ type: 'schedule.prepare', id: schedule.id, expected: schedule.version })
  const question = app.store.list('question')[0]!
  const dailyId = workflowDiscussionId(question.id)
  await finishBoard(dailyId, {
    type: 'workflow.start',
    id: question.id,
    expected: question.version,
    ...team,
    reviewedBrief: workflowBrief(question),
    repositories: [[]],
  })
  const daily = await item('discussion', dailyId)
  assert.deepEqual(daily.intake, { kind: 'schedule', id: schedule.id, entry: sim.now() + '.00' })
  assert.deepEqual(daily.automation, { kind: 'schedule', id: schedule.id })
  const before = await read()
  assert.doesNotMatch(
    JSON.stringify(before),
    /Private report content|Private reply content|Sensitive discussion body/,
  )
  await app.restart()
  assert.deepEqual((await read()).items, before.items)
  assert.equal(sends, 2)
  sim.step('Restart preserves the original trigger, aliases and receipts', { items: before.total })

  // All entries in this burst have the same time. The second page must be
  // stable, and a discussion may have the same native ID as an existing task.
  for (let i = 0; i <= workPageSize; i++)
    await dispatch({
      type: 'discussion.create',
      id: i === 0 ? original.id : 'post-' + i,
      title: 'Batch ' + i,
      body: 'Private message',
    })
  const first = await read({ search: 'BATCH', source: 'board' })
  const rest = await read({ search: 'BATCH', source: 'board', offset: workPageSize })
  assert.equal(first.items.length, workPageSize)
  assert.equal(rest.items.length, 1)
  assert.equal(
    new Set([...first.items, ...rest.items].map((work) => work.id)).size,
    workPageSize + 1,
  )
  assert.equal((await item('discussion', original.id)).title, 'Batch 0')
  assert.equal((await item('task', original.id)).title, original.title)
  assert.equal((await read({ search: 'Private message' })).matching, 0)
  await app.post('work', { lookup: { kind: 'thread', id: '../invalid' } }, 400)
  await app.post('work', { offset: -1 }, 400)
  await app.post('work', { includeSecrets: true }, 400)
  sim.step('Tie-safe pages retain kind-scoped identities', { matches: first.matching })
  await app.restart({
    slack: { ...account, appId: 'AOTHER', send: () => assert.fail('Unexpected send') },
  })
  assert.equal((await read({ source: 'slack' })).matching, 0)
  assert.equal((await read({ lookup: { kind: 'discussion', id: boardId } })).matching, 0)
  assert.equal((await read({ lookup: { kind: 'slack', id: request.id } })).matching, 0)
  sim.step('Changing the bound Slack app removes its handoffs from Work')
})
