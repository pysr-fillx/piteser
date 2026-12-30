import assert from 'node:assert/strict'
import type { Command } from '@piteser/core'
import { agentsResult, assignmentPageSize, type AgentsQuery } from '@piteser/core/operations/agents'
import { workResult } from '@piteser/core/operations/work'
import { scenario } from '../harness.ts'

export default scenario('agents', async (sim) => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const route = { provider: 'cod', model: 'local' } as const
  const slack = {
    teamId: 'TONE',
    appId: 'AONE',
    ownerId: 'UOWNER',
    send: () => assert.fail('No Slack delivery expected'),
  }
  let available = true
  const app = await sim.boot({
    channels: { slack: true, telegram: true },
    slack,
    models: {
      providers: () => [
        { id: 'cod', label: 'Local', available, models: ['local'], defaultModel: 'local' },
      ],
      async *generate(context, _signal, usage) {
        if (context.assignment && context.bot?.id === 'planner') {
          started.resolve()
          await release.promise
          throw new Error('private-provider-error')
        }
        usage?.({ input: 2, output: 1, total: 3 })
        yield 'private-model-reply'
      },
    },
  })
  let seq = 0
  const dispatch = (cmd: Command) => app.agent.dispatch('cmd-' + ++seq, cmd, 'web', 'paired')
  const read = (input: AgentsQuery = {}) => app.read('agents', agentsResult, input)
  async function inspect(id: string, scope?: AgentsQuery['scope'], offset?: number) {
    const view = await read({ id, scope, offset })
    const person = view.agents.find((p) => p.id === id)
    assert.ok(person)
    assert.ok(view.selected)
    assert.equal(view.selected.id, id)
    assert.doesNotMatch(JSON.stringify(view), /private-(provider|model|project|board)/)
    return { person, ...view.selected }
  }
  const startup = await read()
  assert.equal(startup.selected?.id, 'piteser')
  assert.equal(startup.observedAt, sim.now())
  const coordinator = await inspect('piteser')
  const tools = coordinator.tools.map((tool) => tool.id)
  assert.ok(tools.includes('slack') && tools.includes('telegram') && tools.includes('tasks'))
  assert.equal(coordinator.person.position, 'coordinator')
  assert.equal(coordinator.person.route?.available, true)
  assert.ok(!(await inspect('planner')).tools.some((tool) => tool.id === 'slack'))
  assert.equal((await read({ id: 'missing' })).selected, null)
  await app.post('agents', { id: 'planner', role: 'coordinator' }, 400)
  await app.post('agents', { offset: -1 }, 400)
  sim.step('Paired roster reports configured capabilities', { tools })

  const channel = sim.choose(['telegram', 'slack'] as const)
  await dispatch({ type: 'task.create', title: 'Check batch report', botId: 'planner' })
  const { id } = app.store.list('task')[0]!
  const first = app.agent.dispatch('first', { type: 'task.run', id }, channel)
  const delay = sim.choose([350, 2500, 5000])
  try {
    await Promise.race([started.promise, first])
    await sim.advance(delay)
    const active = await inspect('planner')
    assert.equal(active.person.active, 1)
    assert.equal(active.assignments[0]?.status, 'active')
    assert.equal(active.calls[0]?.call.status, 'running')
    assert.equal(active.calls[0]?.call.startedAt, sim.now() - delay)
    assert.equal(active.calls[0]?.call.finishedAt, undefined)
  } finally {
    release.resolve()
    await first
  }
  const failed = await inspect('planner', 'attention')
  assert.equal(failed.person.attention, 1)
  assert.equal(failed.assignments[0]?.status, 'failed')
  const attempt = failed.calls[0]!
  assert.equal(attempt.call.status, 'failed')
  assert.equal(attempt.call.botId, 'planner')
  assert.equal(attempt.call.finishedAt, sim.now())
  assert.deepEqual(attempt.work, { kind: 'task', id })
  sim.step('Clock advances while the assigned model is in flight', { channel, delay })

  await dispatch({ type: 'task.assign', id, botId: 'reviewer' })
  await dispatch({
    type: 'project.update',
    id: 'nep2',
    brief: 'private-project-brief',
    generalists: ['reviewer'],
    expectedVersion: 'initial',
  })
  await app.agent.dispatch('retry', { type: 'task.run', id }, channel)
  const prior = await inspect('planner')
  assert.equal(prior.person.open, 0)
  assert.equal(prior.person.attention, 0)
  assert.ok(!prior.person.projects.includes('nep2'))
  assert.deepEqual(prior.calls, [attempt])
  const next = await inspect('reviewer')
  assert.ok(next.person.projects.includes('nep2'))
  assert.equal(next.calls.length, 1)
  assert.equal(next.calls[0]?.call.status, 'completed')
  assert.equal(next.calls[0]?.call.evidence.projectBrief, false)
  assert.deepEqual(next.calls[0]?.call.usage, { input: 2, output: 1, total: 3 })
  assert.equal(next.assignments[0]?.status, 'review')
  const work = await app.read('work', workResult, { agent: 'reviewer' })
  assert.equal(work.matching, next.matching)
  assert.equal(work.items[0]?.id, next.assignments[0]?.id)
  assert.equal(work.items[0]?.status, next.assignments[0]?.status)
  await dispatch({ type: 'task.set', id, done: true })
  assert.equal((await inspect('reviewer')).person.open, 0)
  assert.equal((await inspect('reviewer', 'closed')).assignments[0]?.status, 'completed')
  sim.step('Work follows reassignment while each attempt retains its actor')

  const timestamp = String(Math.floor(sim.now() / 1000)) + '.000001'
  await app.agent.slackInbox.receive({
    teamId: slack.teamId,
    appId: slack.appId,
    channelId: 'CREPORTS',
    threadTs: timestamp,
    messageTs: timestamp,
    eventId: 'mention',
    sender: 'human',
    senderId: 'UASK',
    text: 'Review this report.',
  })
  const [request] = app.agent.snapshot().slackRequests!
  assert.ok(request)
  const boardId = 'brief-' + request.id
  const finished = Promise.withResolvers<string>()
  const detach = app.store.subscribe((event) => {
    if (
      event.id === boardId &&
      ['discussion.completed', 'discussion.cancelled', 'discussion.failed'].includes(event.type)
    )
      finished.resolve(event.type)
  })
  try {
    await dispatch({
      type: 'discussion.delegate',
      id: boardId,
      create: { title: 'Report review', body: 'private-board-body' },
      coordinator: app.store.read('bot', 'piteser')!,
      specialists: [app.store.read('bot', 'reviewer')!],
    })
    assert.equal(await finished.promise, 'discussion.completed')
  } finally {
    detach()
  }
  for (const [actor, position] of [
    ['piteser', 'coordinator'],
    ['reviewer', 'specialist'],
  ] as const) {
    const scoped = await inspect(actor)
    const board = scoped.calls.filter((call) => call.work.kind === 'slack')
    assert.equal(board.length, 1)
    assert.equal(board[0]?.call.botId, actor)
    assert.equal(board[0]?.work.id, request.id)
    assert.equal(scoped.assignments[0]?.role, position)
    assert.equal(scoped.assignments[0]?.id, request.id)
    assert.deepEqual(
      scoped.assignments[0]?.peers.map((peer) => peer.id),
      [actor === 'piteser' ? 'reviewer' : 'piteser'],
    )
  }
  sim.step('Coordinator and specialist calls on one model point back to a single Slack item')

  await dispatch({
    type: 'bot.update',
    ...route,
    id: 'planner',
    name: 'Original',
    role: 'Prepare reports',
  })
  await dispatch({ type: 'bot.create', ...route, name: 'Planner', role: 'Plan new work' })
  const replacement = (await read()).agents.find((a) => a.name === 'Planner')!
  assert.notEqual(replacement.id, 'planner')
  assert.equal((await inspect(replacement.id)).calls.length, 0)
  const renamed = await inspect('planner')
  assert.equal(renamed.responsibility, 'Prepare reports')
  assert.deepEqual(renamed.calls, [attempt])
  await dispatch({ type: 'bot.delete', id: 'planner' })
  // Simulate a retained pre-upgrade run. Only its pinned task snapshot can establish attribution.
  app.store.db
    .prepare("UPDATE execution SET data=json_remove(data,'$.calls[0].botId') WHERE revision=?")
    .run(attempt.revision)
  available = false
  await app.restart({
    channels: { slack: false, telegram: true },
    slack: { ...slack, appId: 'AOTHER' },
  })
  const former = await inspect('planner')
  assert.equal(former.person.position, 'former')
  assert.equal(former.person.route, undefined)
  assert.deepEqual(former.tools, [])
  assert.equal(former.calls[0]?.call.botId, undefined)
  assert.equal(former.calls[0]?.runId, attempt.runId)
  assert.equal((await inspect(replacement.id)).calls.length, 0)
  const restored = await inspect('reviewer')
  assert.equal(restored.person.route?.available, false)
  assert.deepEqual(restored.calls, next.calls)
  const afterSwitch = await inspect('piteser')
  assert.ok(!afterSwitch.tools.some((tool) => tool.id === 'slack'))
  assert.equal(afterSwitch.calls.length, 0)
  sim.step('Restart retains legacy task evidence without transferring a name or stale access')

  for (let i = 0; i <= assignmentPageSize; i++)
    await dispatch({ type: 'task.create', botId: 'reviewer', title: 'Review ' + i })
  const page1 = await inspect('reviewer')
  const page2 = await inspect('reviewer', 'open', assignmentPageSize)
  assert.equal(page1.matching, assignmentPageSize + 1)
  assert.equal(page2.assignments.length, 1)
  const distinct = new Set([...page1.assignments, ...page2.assignments].map((item) => item.id))
  assert.equal(distinct.size, page1.matching)
  sim.step('All open assignments remain reachable on a busy roster', { total: page1.matching })
})
