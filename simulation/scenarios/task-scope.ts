import assert from 'node:assert/strict'
import { taskGraph, type ChatContext, type Command } from '@piteser/core'
import { workResult } from '@piteser/core/operations/work'
import { createChannelHandler } from '../../apps/bot/src/channels/handler.ts'
import { scenario } from '../harness.ts'

export default scenario('task-scope', async (sim) => {
  const account = {
    teamId: 'TTEST',
    appId: 'ATEST',
    ownerId: 'UFIRST',
    send: () => assert.fail('Unexpected public delivery'),
  }
  const calls: ChatContext[] = []
  const app = await sim.boot({
    slack: account,
    models: {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate(context) {
        calls.push(context)
        if (context.prompt === 'Propose a task')
          yield '{"piteser":{"kind":"task","title":"Canary-Handoff"}}'
        else yield 'Private report'
      },
    },
  })
  let sequence = 0
  const send = (command: Command, status = 200) =>
    app.send('/api/commands', { requestId: 'command-' + ++sequence, command }, status)
  const dm = (text: string, owner = account.ownerId) =>
    createChannelHandler(app.agent)({
      source: 'slack',
      account: [account.teamId, account.appId, owner],
      conversation: ['DDM', 'main'],
      deliveryId: 'message-' + ++sequence,
      text,
    })
  const task = (title: string) => app.store.list('task').find((item) => item.title === title)!
  await dm('task Canary-OLD')
  await dm('task Canary-Completed')
  await dm('ask Propose a task')
  const approval = app.agent.snapshot().approvals[0]!
  await send({ type: 'approval.decide', id: approval.id, approve: true })
  const original = task('Canary-OLD')
  const handoff = task('Canary-Handoff')
  const parent = task('Canary-Completed')
  for (const { id } of [original, handoff])
    await send({ type: 'task.assign', id, botId: 'planner' })
  await send({ type: 'task.set', id: parent.id, done: true })
  await send({
    type: 'task.create',
    title: 'Visible child',
    botId: 'planner',
    dependsOn: [parent.id],
  })
  await send({ type: 'task.create', title: 'Independent task' })
  const child = task('Visible child')
  const expectedDependencies = child.dependencyVersion!
  const independent = task('Independent task')
  await send({ type: 'task.run', id: original.id })
  await sim.advance(0)
  assert.equal(taskGraph(app.agent.snapshot().tasks).blocked(child), false)
  calls.length = 0

  const second = { ...account, ownerId: 'USECOND' }
  await app.restart({ slack: second })
  const snapshot = app.agent.snapshot()
  const visible = snapshot.tasks.find((item) => item.id === child.id)!
  assert.equal(snapshot.tasks.length, 2)
  assert.deepEqual(visible.dependsOn, [])
  assert.equal(visible.unavailableDependencyCount, 1)
  assert.equal(taskGraph(snapshot.tasks).blocked(visible), true)
  const work = await app.read('work', workResult, { lookup: { kind: 'task', id: child.id } })
  assert.deepEqual(work.items[0]?.prerequisites, [
    { title: 'Unavailable prerequisite', done: false },
  ])
  for (const hidden of [parent, original, handoff]) {
    const payload = JSON.stringify([snapshot, work, app.agent.timeline()])
    assert.ok(!payload.includes(hidden.id))
    assert.ok(!payload.includes(hidden.title))
  }
  const revision = app.store.revision
  for (const { id } of [original, handoff]) {
    const changes: Command[] = [
      { type: 'task.assign', id, botId: 'reviewer' },
      { type: 'task.run', id },
      { type: 'task.stop', id },
      { type: 'task.set', id, done: true },
      { type: 'task.dependencies', id, dependsOn: [], expectedDependencies: 'initial' },
      { type: 'task.delete', id },
    ]
    for (const command of changes)
      assert.deepEqual(await send(command, 404), { error: 'Task not found.' })
    assert.match((await dm('report ' + id, second.ownerId)) ?? '', /No matching ID/)
  }
  await send({ type: 'task.create', title: 'Rejected child', dependsOn: [parent.id] }, 409)
  await send(
    {
      type: 'task.dependencies',
      id: independent.id,
      dependsOn: [original.id],
      expectedDependencies: 'initial',
    },
    409,
  )
  await send({ type: 'task.run', id: child.id, expectedDependencies }, 409)
  await send({ type: 'task.set', id: child.id, done: true, expectedDependencies }, 409)
  await send({ type: 'task.dependencies', id: child.id, expectedDependencies, dependsOn: [] }, 409)
  assert.deepEqual(app.store.read('task', child.id)?.dependsOn, [parent.id])
  assert.equal(app.store.revision, revision)
  assert.equal(calls.length, 0)
  const listing = await dm('tasks', second.ownerId)
  assert.doesNotMatch(listing ?? '', /Canary/)
  assert.match(listing ?? '', /Visible child.*blocked/)
  await dm('ask What are my reminders?', second.ownerId)
  assert.deepEqual(calls[0]?.tasks.toSorted(), ['Independent task', 'Visible child'])
  assert.doesNotMatch(JSON.stringify(calls), /Canary/)
  sim.step('A replacement owner cannot mutate, link or run private tasks through paired commands')

  await app.restart({ slack: account })
  const restored = app.agent.snapshot().tasks
  const reopened = restored.find((item) => item.id === child.id)!
  assert.deepEqual(reopened.dependsOn, [parent.id])
  assert.equal(taskGraph(restored).blocked(reopened), false)
  assert.equal(restored.length, 5)
  await send({ type: 'task.assign', id: original.id, botId: 'reviewer' })
  await send({ type: 'task.run', id: original.id })
  await sim.advance(0)
  assert.equal(calls.at(-1)?.prompt, original.title)
  assert.equal(task(original.title).work?.report, 'Private report')
  sim.step('The original owner can run the same task and see the original graph after rebinding')

  calls.length = 0
  for (const boundary of ['task.work_requested', 'task.work_started']) {
    const detach = app.store.subscribe(({ type }) => {
      if (type === boundary) account.ownerId = second.ownerId
    })
    try {
      await send({ type: 'task.run', id: original.id })
      await sim.advance(0)
      assert.equal(task(original.title).work?.status, 'cancelled')
      assert.equal(calls.length, 0)
    } finally {
      detach()
      account.ownerId = 'UFIRST'
    }
  }
  sim.step('A binding change before the model starts cancels the assignment without exposing input')

  const detach = app.store.subscribe(({ type }) => {
    if (type === 'task.reported') account.ownerId = second.ownerId
  })
  try {
    const reply = await dm('work ' + original.id)
    assert.equal(calls.at(-1)?.prompt, original.title)
    assert.doesNotMatch(reply ?? '', /Private report|Canary/)
    assert.ok(!JSON.stringify(app.agent.snapshot()).includes(original.id))
  } finally {
    detach()
    account.ownerId = 'UFIRST'
    calls.length = 0
  }
  sim.step('An account switch before the final DM suppresses a completed private report')

  // An older database can contain a second receipt for the same turn.
  // Its approval still binds the task to the original private conversation.
  const thread = app.store.read('thread', approval.threadId!)!
  app.store.commit('web:' + thread.turns.at(-1)!.id, { type: 'run.started', thread })
  assert.equal(
    app.store.db.prepare('SELECT 1 FROM turn_work WHERE owner_id=?').get(handoff.id),
    undefined,
  )
  await app.restart({ slack: second })
  assert.ok(!app.agent.scope.visibleTasks().some((item) => item.id === handoff.id))
  await send({ type: 'task.run', id: handoff.id }, 404)
  assert.equal(calls.length, 0)
  sim.step('A conflicting legacy run receipt cannot expose a private approval handoff')
  await app.restart({ slack: account })
  await send({ type: 'thread.delete', id: thread.id })
  assert.ok(app.agent.snapshot().tasks.some(({ id }) => id === handoff.id))
  assert.equal(app.store.read('approval', approval.id), undefined)
  await app.restart({ slack: second })
  assert.ok(!app.agent.snapshot().tasks.some(({ id }) => id === handoff.id))
  assert.ok(app.agent.scope.hiddenTriggers('task').has(handoff.id))
  await send({ type: 'task.run', id: handoff.id }, 404)
  sim.step('Deleting the conversation removes its links without transferring an approved task')
  await app.restart({ slack: account })
  await send({ type: 'task.delete', id: handoff.id })
  app.store.commit(null, {
    type: 'task.created',
    task: { ...handoff, title: 'Unrelated web task' },
  })
  await app.restart({ slack: second })
  assert.equal(
    app.agent.snapshot().tasks.find(({ id }) => id === handoff.id)?.title,
    'Unrelated web task',
  )
  sim.step('A new task using the same ID does not inherit a deleted lifetime')
})
