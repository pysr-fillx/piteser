import assert from 'node:assert/strict'
import { workflowBrief, workflowDiscussionId, type Command, type SlackMention } from '@piteser/core'
import {
  activityPageSize,
  activityResult,
  type ActivityQuery,
} from '@piteser/core/operations/activity'
import { workResult, type WorkRef } from '@piteser/core/operations/work'
import { scenario } from '../harness.ts'

export default scenario('activity', async (sim) => {
  const account = { teamId: 'TONE', appId: 'AONE', ownerId: 'UOWNER' }
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const duration = sim.choose([250, 500, 1375])
  let deliveries = 0
  const app = await sim.boot({
    slack: {
      ...account,
      async send() {
        return ++deliveries === 1 ? 'unknown' : 'sent'
      },
    },
    models: {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['local'], defaultModel: 'local' },
      ],
      async *generate(context, _signal, usage) {
        if (context.runId === 'legacy') {
          yield '{"piteser":{"kind":"task","title":"PRIVATE continuation"}}'
        } else if (context.assignment || context.discussion || context.threadId === 'telegram-dm') {
          yield 'PRIVATE report'
        } else if (context.runId === 'first') {
          started.resolve()
          await release.promise
          usage?.({ input: 7, output: 3, total: 10 })
          yield '{"piteser":{"kind":"task","title":"PRIVATE task"}}'
        } else throw new Error('PRIVATE provider error')
      },
    },
  })
  let sequence = 0
  const dispatch = (cmd: Command) =>
    app.agent.dispatch('activity-' + ++sequence, cmd, 'web', 'paired')
  async function read(input: ActivityQuery = {}) {
    const page = await app.read('activity', activityResult, input)
    assert.doesNotMatch(JSON.stringify(page), /PRIVATE|web:first|paired/)
    return page
  }
  const chat = { kind: 'thread', id: 'chat' } as const
  const ask = (runId: string) =>
    app.agent.run(
      { threadId: chat.id, runId, prompt: 'PRIVATE prompt', provider: 'cod', model: 'local' },
      'web',
      () => {},
      undefined,
      'paired',
    )
  const pending = ask('first')
  try {
    await Promise.race([started.promise, pending])
    const active = await read({ work: chat })
    assert.equal(active.selected?.status, 'active')
    assert.equal(active.entries[0]?.run?.calls[0]?.status, 'running')
    assert.equal(active.summary.meanMs, undefined)
    await sim.advance(duration)
  } finally {
    release.resolve()
    await pending
  }
  const action = app.store.list('approval')[0]!
  await dispatch({ type: 'approval.decide', id: action.id, approve: true })
  const first = await read({ work: chat })
  const timeline = async (lookup: WorkRef) =>
    (await app.read('work', workResult, { lookup, timeline: true })).items[0]?.events
  const strip = (trace: typeof first) =>
    trace.entries.toReversed().map(({ at, type }) => ({ at, type }))
  assert.deepEqual(await timeline(chat), strip(first))
  assert.equal((await app.read('work', workResult, { lookup: chat })).items[0]?.events, undefined)
  assert.equal(first.selected?.kind, 'task')
  const task = { kind: 'task', id: first.selected.id } as const
  assert.deepEqual(
    first.entries.map((event) => event.type),
    ['action.completed', 'task.created', 'approval.accepted', 'approval.requested', 'run.started'],
  )
  assert.equal(first.entries[0]?.action, 'task')
  assert.deepEqual(first.entries.at(-1)?.intake, { ...chat, entry: 'first' })
  assert.deepEqual(first.summary, {
    runs: 1,
    finished: 1,
    failed: 0,
    meanMs: duration,
    calls: 1,
    metered: 1,
    tokens: 10,
  })
  await assert.rejects(ask('second'))
  const failed = await read({ work: chat })
  assert.equal(failed.entries.length, 1)
  assert.equal(failed.summary.failed, 1)
  assert.equal(failed.summary.metered, 0)
  assert.equal(failed.entries[0]?.run?.calls[0]?.status, 'failed')
  assert.deepEqual((await read({ work: task })).entries, first.entries)
  const aggregate = await read()
  assert.equal(aggregate.summary.calls, 2)
  assert.equal(aggregate.summary.metered, 1)
  assert.equal(aggregate.summary.tokens, 10)
  sim.step(
    'An approved handoff keeps its own run and excludes a later failed turn',
    aggregate.summary,
  )

  await dispatch({ type: 'task.create', title: 'PRIVATE work', botId: 'planner' })
  const assigned = app.store.list('task').find((item) => item.id !== task.id)!
  const work = { kind: 'task', id: assigned.id } as const
  await app.agent.dispatch('run', { type: 'task.run', id: assigned.id }, 'telegram')
  const report = await read({ work, stage: 'execution' })
  assert.equal(report.selected?.status, 'review')
  assert.equal(report.summary.runs, 1)
  assert.equal(report.summary.calls, 1)
  assert.equal(report.entries[0]?.type, 'task.reported')
  const span = report.entries.find((entry) => entry.run)?.run
  assert.equal(span?.status, 'completed')
  assert.equal(span.calls[0]?.botId, 'planner')
  await dispatch({ type: 'task.set', id: work.id, done: true })
  assert.equal((await read({ work })).selected?.status, 'completed')
  sim.step('A completed assignment leaves work open until the owner confirms it')

  // Old clients could continue a channel conversation privately. Reusing
  // the channel's native turn ID makes both receipts ambiguous.
  const dm = { kind: 'thread', id: 'telegram-dm' } as const
  const message = (source: 'web' | 'telegram', runId: string) =>
    app.agent.run(
      { threadId: dm.id, runId, prompt: 'PRIVATE message', provider: 'cod', model: 'local' },
      source,
      () => {},
    )
  await message('telegram', 'dm-1')
  await message('telegram', 'dm-2')
  await message('web', 'legacy')
  const direct = await read({ work: dm })
  assert.equal(direct.selected?.intake, undefined)
  assert.deepEqual(
    direct.entries.map((event) => event.intake?.entry),
    ['dm-2', 'dm-1'],
  )
  await message('web', 'dm-2')
  const unambiguous = await read({ source: 'telegram' })
  assert.equal(unambiguous.summary.runs, 1)
  assert.deepEqual(unambiguous.entries[0]?.intake, { ...dm, entry: 'dm-1' })
  await dispatch({ type: 'thread.delete', id: dm.id })
  assert.equal((await read({ source: 'telegram' })).entries.length, 0)
  sim.step('A private continuation cannot supply a channel receipt')

  await dispatch({
    type: 'workflow.create',
    definition: {
      title: 'PRIVATE audit',
      brief: 'PRIVATE daily check',
      finish: 'PRIVATE summary.',
      inputs: [],
      specialistIds: ['planner'],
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
  await dispatch({ type: 'schedule.prepare', id: schedule.id, expected: schedule.version })
  const question = app.store.list('question')[0]!
  const scheduled = { kind: 'discussion', id: workflowDiscussionId(question.id) } as const
  const finish = Promise.withResolvers<string>()
  const detach = app.store.subscribe(({ type, id }) => {
    if (
      id === scheduled.id &&
      ['discussion.completed', 'discussion.failed', 'discussion.cancelled'].includes(type)
    )
      finish.resolve(type)
  })
  try {
    await dispatch({
      type: 'workflow.start',
      id: question.id,
      expected: question.version,
      specialists: [app.store.read('bot', 'planner')!],
      coordinator: app.store.read('bot', 'piteser')!,
      reviewedBrief: workflowBrief(question),
      repositories: [[]],
    })
    assert.equal(await finish.promise, 'discussion.completed')
  } finally {
    detach()
  }
  const daily = await read({ work: scheduled, source: 'schedule' })
  assert.deepEqual(daily.entries.find((event) => event.type === 'question.requested')?.intake, {
    kind: 'schedule',
    id: schedule.id,
    entry: sim.now() + '.00',
  })
  assert.ok(daily.entries.some((event) => event.type === 'question.started'))
  assert.equal(daily.summary.runs, 1)
  assert.ok(daily.summary.calls > 1)
  assert.equal(daily.entries[0]?.type, 'discussion.completed')
  sim.step('The scheduled brief links to one Board run with all model calls', daily.summary)

  const root = String(Math.floor(sim.now() / 1000)) + '.000001'
  const mention: SlackMention = {
    teamId: account.teamId,
    appId: account.appId,
    channelId: 'CREPORTS',
    threadTs: root,
    messageTs: root,
    sender: 'human',
    senderId: 'UMAYA',
    eventId: 'arrival',
    text: 'Investigate this PRIVATE report.',
  }
  await app.agent.slackInbox.receive(mention)
  const [request] = app.agent.snapshot().slackRequests!
  assert.ok(request)
  const board = { kind: 'discussion', id: 'brief-' + request.id } as const
  await dispatch({
    type: 'discussion.create',
    id: board.id,
    title: 'PRIVATE',
    body: 'PRIVATE report',
  })
  await dispatch({
    type: 'slack.reply',
    id: request.id,
    version: request.version,
    text: 'PRIVATE reply',
  })
  const slack = await read({ work: board })
  assert.equal(slack.selected?.kind, 'slack')
  assert.equal(slack.selected.id, request.id)
  assert.equal(slack.selected.status, 'blocked')
  assert.ok(slack.entries.some((event) => event.type === 'discussion.created'))
  assert.ok(slack.entries.some((event) => event.type === 'slack.mention_received'))
  const receipt = await read({ stage: 'delivery', source: 'slack' })
  assert.deepEqual(
    receipt.entries.map((event) => event.type),
    ['slack.delivery_unknown', 'slack.reply_claimed'],
  )
  await app.agent.slackInbox.receive({
    ...mention,
    eventId: 'reply',
    messageTs: root.slice(0, -1) + '2',
    text: 'Please include the PRIVATE logs.',
  })
  const follow = app.agent.snapshot().slackRequests!.find((item) => item.id !== request.id)!
  const related = { kind: 'discussion', id: 'brief-' + follow.id } as const
  await dispatch({
    type: 'discussion.create',
    id: related.id,
    title: 'PRIVATE',
    body: 'PRIVATE notes',
  })
  await dispatch({
    type: 'slack.reply',
    id: follow.id,
    version: follow.version,
    text: 'PRIVATE response',
  })
  const joined = await read({ work: { kind: 'slack', id: follow.id } })
  assert.equal(joined.selected?.id, request.id)
  assert.equal(joined.selected.status, 'blocked')
  assert.deepEqual(await timeline(board), strip(joined))
  assert.deepEqual((await read({ work: related })).entries, joined.entries)
  assert.deepEqual(
    joined.entries
      .filter((event) => event.type === 'discussion.created')
      .map((event) => event.intake?.id),
    [follow.id, request.id],
  )
  assert.equal(joined.entries[0]?.type, 'slack.reply_sent')
  assert.equal(joined.entries[0]?.intake?.id, follow.id)
  await app.agent.slackInbox.receive({
    ...mention,
    eventId: 'new',
    messageTs: root.slice(0, -1) + '3',
    text: 'New work: PRIVATE audit',
  })
  assert.deepEqual((await read({ work: board })).entries, joined.entries)
  await app.restart()
  assert.deepEqual((await read({ work: board })).entries, joined.entries)
  assert.equal(deliveries, 2)
  sim.step('Slack continuations share a work trace and keep independent delivery receipts')
  await app.restart({
    slack: { ...account, ownerId: 'UOTHER', send: () => assert.fail('Unexpected delivery') },
  })
  assert.equal((await read({ source: 'slack' })).entries.length, 0)
  assert.equal((await read({ work: board })).selected, null)
  assert.equal(await timeline(board), undefined)
  assert.equal((await read({ work: { kind: 'slack', id: request.id } })).entries.length, 0)
  sim.step('An unknown receipt stays unknown and its private handoff follows the owner scope')

  // A discussion shares a native ID with an unrelated task. Every event in
  // this burst has the same timestamp, including one inserted between pages.
  const open = (id: string) =>
    dispatch({ type: 'discussion.create', id, title: 'PRIVATE discussion', body: 'PRIVATE notes' })
  await open(task.id)
  for (let i = 1; i < activityPageSize; i++) await open('board-' + i)
  assert.equal((await read({ source: 'board' })).next, undefined)
  await open('extra')
  const page = await read({ source: 'board' })
  assert.equal(page.entries.length, activityPageSize)
  assert.ok(page.next)
  await open('newer')
  const tail = await read({ source: 'board', before: page.next })
  assert.equal(tail.entries.length, 1)
  assert.deepEqual(tail.entries[0]?.work, { kind: 'discussion', id: task.id })
  assert.deepEqual((await read({ work: task })).entries, first.entries)
  await dispatch({ type: 'discussion.delete', id: task.id })
  await open(task.id)
  assert.equal((await read({ source: 'board', before: page.next })).entries.length, 0)
  await app.post('activity', { before: 0 }, 400)
  await app.post('activity', { work: { kind: 'thread', id: '../invalid' } }, 400)
  await app.post('activity', { includeSensitive: true }, 400)
  assert.deepEqual(
    (await timeline({ kind: 'discussion', id: task.id }))?.map((row) => row.type),
    ['discussion.created'],
  )
  assert.deepEqual(await timeline(task), strip(first))
  sim.step('Revision cursors handle concurrent arrivals and suppress deleted lifetimes')
})
