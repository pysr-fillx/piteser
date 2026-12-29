import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Agent, Store } from '@piteser/agent'
import { command, taskGraph, type ChatContext, type Command, type ProjectKey } from '@piteser/core'

function fixture(t: TestContext) {
  const store = new Store(':memory:')
  const calls: ChatContext[] = []
  const proceed = Promise.withResolvers<void>()
  const agent = new Agent(
    store,
    {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['local'], defaultModel: 'local' },
      ],
      async *generate(context) {
        calls.push(context)
        await proceed.promise
        yield 'Private result'
      },
    },
    { connections: [], lookup: () => assert.fail() },
  )
  t.after(async () => {
    proceed.resolve()
    await agent.close()
  })
  const send = (cmd: Command) => agent.dispatch(crypto.randomUUID(), cmd, 'web', 'phone')
  const get = (id: string) => store.read('task', id)!
  const expected = (id: string) => ({
    id,
    expectedDependencies: get(id).dependencyVersion ?? 'initial',
  })
  const change = (id: string, dependsOn: string[]) =>
    send({ type: 'task.dependencies', ...expected(id), dependsOn })
  const set = (id: string, done: boolean) => send({ type: 'task.set', ...expected(id), done })
  const add = async (title: string, dependsOn?: string[], project?: ProjectKey) => {
    await send({ type: 'task.create', title, botId: 'planner', dependsOn, project })
    return store.list('task').find((task) => task.title === title)!.id
  }
  return { agent, calls, proceed, send, get, add, change, set, expected }
}

test('only the paired owner can link distinct tasks inside one explicit scope, including private tasks', async (t) => {
  const { agent, add, get, send, change } = fixture(t)
  const a = await add('First')
  const b = await add('Second', [a])
  const c = await add('Last', [b])
  const cmd = {
    type: 'task.dependencies',
    id: a,
    dependsOn: [b],
    expectedDependencies: 'initial',
  } as const
  await assert.rejects(agent.dispatch('dm', { ...cmd, dependsOn: [b] }, 'slack', 'phone'), {
    status: 403,
  })
  await assert.rejects(agent.dispatch('web', { ...cmd, dependsOn: [b] }, 'web'), { status: 403 })
  assert.equal(command.safeParse({ ...cmd, dependsOn: [b, b] }).success, false)
  assert.equal(
    command.safeParse({ type: 'task.delegate', title: 'Bad', botId: 'planner', dependsOn: [a] })
      .success,
    false,
  )
  await assert.rejects(change(a, [a]), { status: 409 })
  await assert.rejects(change(a, [c]), { status: 409 })
  await assert.rejects(change(a, ['missing']), { status: 409 })
  const scoped = await add('Scoped', [], 'cashmine')
  const other = await add('Other', [], 'fillx')
  await assert.rejects(change(scoped, [other]), { status: 409 })
  await assert.rejects(change(scoped, [c]), { status: 409 })
  await assert.rejects(change(a, [scoped]), { status: 409 })
  await assert.rejects(add('New scoped', [scoped], 'fillx'), { status: 409 })
  const same = await add('Same', [scoped], 'cashmine')
  assert.deepEqual(get(same).dependsOn, [scoped])
  await send({
    type: 'project.update',
    id: 'cashmine',
    brief: '',
    generalists: [],
    expectedVersion: 'initial',
  })
  await assert.rejects(send({ type: 'task.assign', id: scoped, botId: 'planner' }), { status: 409 })
  assert.equal(get(a).dependsOn, undefined)
})

test('blocked work cannot start or finish, dependency completion never runs a model, reopening is guarded', async (t) => {
  const { agent, add, set, send, calls, expected, change, get, proceed } = fixture(t)
  const a = await add('First secret')
  const b = await add('Another secret')
  const child = await add('Write a summary', [a, b])
  const status = () => taskGraph(agent.snapshot().tasks).status(get(child))
  assert.equal(status(), 'blocked')
  const run = { type: 'task.run', ...expected(child) } as const
  await assert.rejects(send(run), { status: 409 })
  await assert.rejects(agent.dispatch('dm', { type: 'task.run', id: child }, 'telegram'), {
    status: 409,
  })
  await assert.rejects(set(child, true), { status: 409 })
  await assert.rejects(send({ type: 'task.delete', id: a }), { status: 409 })
  await set(a, true)
  await assert.rejects(send(run), { status: 409 })
  await set(b, true)
  assert.equal(status(), 'ready')
  assert.equal(calls.length, 0)
  await set(a, false)
  assert.equal(status(), 'blocked')
  await set(a, true)
  await send(run)
  await t.waitFor(() => assert.equal(calls.length, 1))
  assert.equal(status(), 'active')
  assert.doesNotMatch(JSON.stringify(calls), /secret/)
  await assert.rejects(set(b, false), { status: 409 })
  await assert.rejects(change(child, [a]), { status: 409 })
  proceed.resolve()
  await t.waitFor(() => assert.equal(get(child).work?.status, 'completed'))
  assert.equal(agent.timeline().runs[0]?.kind, 'task')
  assert.equal(agent.timeline().runs[0]?.calls.length, 1)
  assert.equal(get(child).done, false)
  await set(child, true)
  await assert.rejects(set(a, false), { status: 409 })
  await assert.rejects(change(child, []), { status: 409 })
  await set(child, false)
  await change(child, [])
  assert.equal(get(child).workHistory?.[0]?.report, 'Private result')
  await send({ type: 'task.delete', id: a })
  await send({ type: 'task.delete', ...expected(child) })
  assert.deepEqual(agent.timeline().runs, [])
})

test('a stale dependency form or run is rejected even after the links return to the original set', async (t) => {
  const { add, expected, change, set, send, calls } = fixture(t)
  const a = await add('First')
  const b = await add('Second')
  await set(a, true)
  const old = expected(b)
  await change(b, [a])
  const middle = expected(b)
  await change(b, [])
  await assert.rejects(send({ type: 'task.dependencies', ...old, dependsOn: [a] }), { status: 409 })
  await assert.rejects(send({ type: 'task.run', ...middle }), { status: 409 })
  await assert.rejects(send({ type: 'task.run', id: b }), { status: 409 })
  await assert.rejects(send({ type: 'task.set', ...old, done: true }), { status: 409 })
  assert.equal(calls.length, 0)
})
