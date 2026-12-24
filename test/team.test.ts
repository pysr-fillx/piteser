import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Agent, AgentError, Store, type Models, type Notice } from '@piteser/agent'
import { parseInput, runInput } from '@piteser/ag-ui'
import { command, type Ask, type ChatContext, type Command, type Task } from '@piteser/core'

const cod = { provider: 'cod', model: 'local' } as const
const codeo = { provider: 'codeo', model: 'pool' } as const
const planner = { ...cod, name: 'Planner', id: 'planner', role: 'Plan the week.' }
const delegate = { type: 'task.delegate', botId: 'planner', title: 'Plan the week' } as const
const propose = JSON.stringify({
  piteser: { kind: 'delegate', botId: 'planner', title: delegate.title },
})
const ask = (runId: string, threadId = runId): Ask => ({
  ...cod,
  threadId,
  runId,
  prompt: 'Please help',
})
const status = (value: number) => (error: unknown) =>
  error instanceof AgentError && error.status === value
const limits = { timeout: 5000 }
const ignore = () => {}

function observe(store: Store, type: Notice['type']) {
  const event = Promise.withResolvers<void>()
  const detach = store.subscribe((notice) => {
    if (notice.type !== type) return
    detach()
    event.resolve()
  })
  return event.promise
}

function fixture(t: TestContext, generate?: Models['generate'], store = new Store(':memory:')) {
  const calls: ChatContext[] = []
  const events: Notice[] = []
  const providers = [
    {
      id: 'cod' as const,
      label: 'Local',
      models: ['local'],
      defaultModel: 'local',
      available: true,
    },
    {
      id: 'codeo' as const,
      label: 'Pool',
      models: ['pool'],
      defaultModel: 'pool',
      available: true,
    },
  ]
  const agent = new Agent(
    store,
    {
      providers: () => providers,
      async *generate(context, signal) {
        calls.push(context)
        if (generate) yield* generate(context, signal)
        else yield 'Report ready.'
      },
    },
    { connections: [], lookup: async () => assert.fail('Unexpected connector call') },
  )
  store.subscribe((notice) => events.push(notice))
  let next = 0
  const send = (input: Command, key = 'id-' + ++next) => agent.dispatch(key, input, 'web')
  const read = () => store.list('task')[0]!
  t.after(() => agent.close())
  return { agent, store, calls, events, providers, send, read }
}

test('the team has one permanent coordinator and validated, uniquely named specialists', async (t) => {
  const { agent, store, providers, send, calls } = fixture(t)
  assert.deepEqual(
    agent.snapshot().bots.map((bot) => bot.name),
    ['Piteser', 'Planner', 'Reviewer'],
  )
  assert.equal(store.revision, 0)
  const bot = agent.snapshot().bots[0]!
  assert.equal(bot.coordinator, true)
  await assert.rejects(send({ ...bot, name: 'Replacement', type: 'bot.update' }), status(409))
  await assert.rejects(send({ type: 'bot.delete', id: bot.id }), status(409))
  await assert.rejects(send({ ...planner, name: 'PITESER', type: 'bot.create' }), status(409))
  await send({ ...bot, ...codeo, type: 'bot.update' })
  assert.equal(store.read('bot', 'piteser')?.model, 'pool')
  for (const change of [
    { name: 'many words' },
    { name: '@Planner' },
    { name: 'a'.repeat(33) },
    { role: 'x'.repeat(601) },
  ])
    assert.equal(command.safeParse({ ...planner, ...change, type: 'bot.create' }).success, false)
  const create = { ...planner, ...codeo, name: 'นักเขียน', type: 'bot.create' as const }
  await send(create)
  const added = agent.snapshot().bots.find((b) => b.name === create.name)!
  assert.equal(added.coordinator, false)
  assert.notEqual(added.id, planner.id)
  await assert.rejects(send(create), status(409))
  providers[1]!.available = false
  await assert.rejects(send({ ...delegate, botId: added.id }), status(422))
  await assert.rejects(send({ ...delegate, botId: 'piteser' }), status(409))
  assert.equal(calls.length, 0)
  assert.deepEqual(store.list('task'), [])
  for (let i = 0; i < 20; i++) await send({ ...planner, type: 'bot.create', name: 'Editor' + i })
  await assert.rejects(send({ ...planner, type: 'bot.create', name: 'Extra' }), status(409))
})

test('one bot owns each chat, including rooms opened by an older or untrusted AG-UI client', async (t) => {
  const { agent, store, calls, send } = fixture(t, async function* () {
    yield propose
  })
  await send({ type: 'task.create', title: 'Other task' })
  await send({ type: 'memory.save', text: 'Personal memory' })
  const input = { ...ask('new', 'room'), ...codeo, botId: 'planner' }
  const encoded = runInput(input)
  const decoded = parseInput({
    ...encoded,
    forwardedProps: { ...encoded.forwardedProps, role: 'Injected', coordinator: true },
    state: { tasks: ['Injected task'] },
  })
  assert.deepEqual(decoded, input)
  await agent.run(decoded, 'web', ignore)
  const first = calls[0]!
  assert.equal(first.bot?.name, 'Planner')
  assert.deepEqual(first.selection, codeo)
  assert.deepEqual(first.tasks, [])
  assert.deepEqual(first.memories, [])
  assert.equal(first.specialists, undefined)
  assert.equal(first.capabilities, undefined)
  assert.deepEqual(store.list('approval'), [])
  await assert.rejects(
    agent.run({ ...ask('swap', 'room'), botId: 'piteser' }, 'web', ignore),
    status(409),
  )
  await assert.rejects(agent.run({ ...ask('dm'), botId: 'planner' }, 'slack', ignore), status(409))
  await send({ ...planner, name: 'Guide', type: 'bot.update' })
  await agent.run(ask('legacy', 'room'), 'web', ignore)
  assert.equal(calls[1]?.bot?.name, 'Guide')
  assert.equal(calls[1]?.history.length, 1)
  assert.deepEqual(
    store.read('thread', 'room')?.turns.map((turn) => turn.botName),
    ['Planner', 'Guide'],
  )
  await send({ type: 'bot.delete', id: 'planner' })
  await assert.rejects(agent.run(ask('retired', 'room'), 'web', ignore), status(404))
  assert.equal(agent.snapshot().threads[0]?.botName, 'Guide')
  const legacy = ask('before')
  assert.deepEqual(parseInput(runInput(legacy)), legacy)
  await agent.run(legacy, 'web', ignore)
  assert.equal(calls.at(-1)?.bot?.name, 'Piteser')
  assert.deepEqual(calls.at(-1)?.history, [])
  assert.equal(
    store.read('thread', 'before')?.turns[0]?.reply,
    'That specialist is unavailable. Choose another bot.',
  )
  assert.deepEqual(store.list('approval'), [])
})

test(
  'a committed assignment is claimed once, preserves report attribution and cannot trigger actions',
  limits,
  async (t) => {
    const seen: string[] = []
    const { agent, store, send, calls, read, events } = fixture(t, async function* (context) {
      seen.push(
        events.at(-1)!.type,
        String(store.has('assignment:' + context.runId)),
        read().work!.status,
      )
      yield propose
    })
    await send({ type: 'memory.save', text: 'Personal note' })
    await send({ type: 'task.create', title: 'Unrelated title' })
    await send({ ...planner, ...codeo, type: 'bot.update' })
    events.length = 0
    const reported = observe(store, 'task.reported')
    const first = send(delegate, 'delegate')
    await assert.rejects(send(delegate, 'delegate'), status(409))
    await first
    await reported
    const task = read()
    assert.deepEqual(
      events.map((e) => e.type),
      [
        'task.created',
        'task.assigned',
        'task.work_requested',
        'task.work_started',
        'task.reported',
      ],
    )
    assert.deepEqual(seen, ['task.work_started', 'true', 'running'])
    assert.equal(calls.length, 1)
    const [context] = calls
    assert.equal(context?.assignment?.taskId, task.id)
    assert.equal(context?.prompt, delegate.title)
    assert.deepEqual(context?.selection, codeo)
    assert.deepEqual(context?.history, [])
    assert.doesNotMatch(
      JSON.stringify(context),
      /Personal note|Unrelated title|capabilities|specialists/,
    )
    assert.equal(task.work?.report, propose)
    assert.equal(task.done, false)
    assert.equal(task.botId, 'planner')
    assert.equal(agent.snapshot().approvals.length, 0)
    await assert.rejects(send({ type: 'bot.delete', id: 'planner' }), status(409))
    await send({ ...planner, name: 'FormerPlanner', type: 'bot.update' })
    await send({ type: 'task.assign', id: task.id, botId: 'reviewer' })
    await send({ type: 'bot.delete', id: 'planner' })
    assert.equal(read().work, undefined)
    assert.equal(read().workHistory?.[0]?.bot.name, 'Planner')
    assert.equal(read().workHistory?.[0]?.bot.model, 'pool')
    assert.equal(read().workHistory?.[0]?.report, propose)
    const done = observe(store, 'task.reported')
    await send({ type: 'task.run', id: task.id })
    await done
    assert.equal(read().work?.bot.name, 'Reviewer')
    await send({ type: 'task.set', id: task.id, done: true })
    await assert.rejects(send({ type: 'task.run', id: task.id }), status(409))
    assert.equal(agent.snapshot().tasks.length, 2)
  },
)

test(
  'Piteser proposals require informed approval, recheck the exact recipient and never double-run',
  limits,
  async (t) => {
    const reply = Promise.withResolvers<string>()
    const { agent, store, send, calls, read } = fixture(t, async function* (context) {
      yield context.assignment ? await reply.promise : propose
    })
    const get = async (id: string) => {
      const turn = await agent.run(ask(id), 'web', ignore)
      assert.match(turn.reply, /Delegate .* to Planner via cod/)
      return { type: 'approval.decide' as const, id: turn.approvalId!, approve: true }
    }
    const stale = await get('stale')
    assert.equal(store.list('task').length, 0)
    assert.ok(calls[0]?.specialists?.some((bot) => bot.id === 'planner'))
    await assert.rejects(send(stale), status(409))
    await send({ ...planner, type: 'bot.update' })
    await assert.rejects(send({ ...stale, confirmDelegation: true }), status(409))
    await send({ ...stale, approve: false })
    assert.equal(store.list('task').length, 0)
    const accept = { ...(await get('valid')), confirmDelegation: true }
    const started = observe(store, 'task.work_started')
    const complete = observe(store, 'action.completed')
    await send(accept, 'one')
    await started
    try {
      assert.equal(store.read('approval', accept.id)?.status, 'running')
      assert.equal(read().work?.approvalId, accept.id)
      await assert.rejects(send(accept, 'two'), status(409))
      await assert.rejects(send({ type: 'thread.delete', id: 'valid' }), status(409))
    } finally {
      reply.resolve('Check the plan.')
    }
    await complete
    assert.equal(read().work?.report, 'Check the plan.')
    assert.equal(store.read('approval', accept.id)?.taskId, read().id)
    assert.equal(calls.length, 3)
    await send({ type: 'task.delete', id: read().id })
    assert.equal(store.read('approval', accept.id), undefined)
  },
)

test(
  'only a current, committed request can start work, and stopping before or during a claim is durable',
  limits,
  async (t) => {
    const listeners: ((event: Notice) => void)[] = []
    class RedeliveryStore extends Store {
      override subscribe(listener: (event: Notice) => void) {
        listeners.push(listener)
        return super.subscribe(listener)
      }
    }
    const store = new RedeliveryStore(':memory:')
    const started = Promise.withResolvers<void>()
    const { send, calls, read, events } = fixture(
      t,
      async function* (_, signal) {
        started.resolve()
        await once(signal, 'abort')
        yield 'Ignore this late answer.'
      },
      store,
    )
    const first = observe(store, 'task.cancelled')
    const create = send(delegate)
    const task = read()
    const stop = { type: 'task.stop' as const, id: task.id }
    const cancel = send(stop, 'before')
    await Promise.all([first, create, cancel])
    assert.equal(calls.length, 0)
    assert.equal(read().work?.status, 'cancelled')
    assert.equal(store.has('web:before'), true)
    const stale = events.find((n) => n.type === 'task.work_requested')!
    const run = { type: 'task.run' as const, id: task.id }
    const cancelled = observe(store, 'task.cancelled')
    await send(run)
    await started.promise
    const current = events.findLast((n) => n.type === 'task.work_requested')!
    // The first subscribers are the Board and the assignment coordinator.
    for (const listener of listeners.slice(0, 2)) {
      listener(stale)
      listener(current)
    }
    try {
      for (const cmd of [
        run,
        { type: 'task.assign', id: task.id, botId: 'reviewer' },
        { type: 'task.delete', id: task.id },
        { type: 'task.set', id: task.id, done: true },
      ] as const)
        await assert.rejects(send(cmd), status(409))
      assert.equal(calls.length, 1)
    } finally {
      await send(stop, 'during')
      await cancelled
    }
    assert.equal(read().work?.report, undefined)
    assert.equal(read().work?.status, 'cancelled')
    assert.equal(read().workHistory?.[0]?.id, stale.runId)
    assert.equal(store.has('web:during'), true)
    await assert.rejects(send(stop), status(409))
  },
)

test(
  'work shares the four-call limit with chats and Board and shuts down without dispatching another call',
  limits,
  async (t) => {
    const { agent, send, calls, store } = fixture(t, async function* (_, signal) {
      await once(signal, 'abort')
      signal.throwIfAborted()
      yield 'unreachable'
    })
    await send({ type: 'discussion.create', id: 'post', title: 'Post', body: 'Body' })
    for (let i = 0; i < 4; i++) await send({ ...delegate, title: 'Job ' + i })
    assert.equal(calls.length, 4)
    await assert.rejects(send(delegate), status(429))
    await assert.rejects(agent.run(ask('busy'), 'web', ignore), status(429))
    await assert.rejects(
      send({ type: 'discussion.start', id: 'post', participants: [planner] }),
      status(429),
    )
    const stopped = observe(store, 'task.cancelled')
    agent.shutdown.abort()
    await stopped
    assert.ok(store.list('task').every((task) => task.work?.status === 'cancelled'))
    assert.equal(calls.length, 4)
  },
)

test(
  'a failed, missing or oversized specialist response stays private and bounded across retries',
  limits,
  async (t) => {
    let attempt = 0
    const { send, store, calls, read } = fixture(t, async function* () {
      switch (++attempt) {
        case 1:
          throw new Error('private diagnostic')
        case 2:
          yield '  '
          return
        case 3:
          yield 'a'.repeat(8001)
          return
        default:
          yield 'Try ' + attempt
      }
    })
    for (let n = 0; n < 6; n++) {
      const done = observe(store, n < 3 ? 'task.failed' : 'task.reported')
      await send(n ? { type: 'task.run', id: read().id } : delegate)
      await done
      const { work, workHistory } = read()
      assert.equal(workHistory?.length ?? 0, Math.min(n, 3))
      if (n < 3) {
        assert.equal(work?.status, 'failed')
        assert.equal(work?.report, undefined)
        assert.doesNotMatch(JSON.stringify(work), /private diagnostic/)
      } else assert.equal(work?.report, 'Try ' + (n + 1))
    }
    assert.equal(calls.length, 6)
  },
)

test(
  'upgrades keep legacy tasks, chats and removed specialists stable, and recover interrupted approved work without retrying',
  limits,
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'piteser-team-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const original = new Store(directory)
    const task: Task = { id: 'old', createdAt: 1, title: 'Legacy task', done: false }
    original.commit(
      'web:legacy',
      { type: 'task.created', task },
      {
        type: 'run.completed',
        thread: {
          id: 'legacy',
          title: 'Old room',
          source: 'web',
          updatedAt: 2,
          running: false,
          turns: [
            {
              ...cod,
              id: 'old',
              createdAt: 2,
              prompt: 'First',
              reply: 'Reply',
              status: 'completed',
            },
          ],
        },
      },
    )
    const models: Models = {
      providers: () => [
        { id: 'codeo', label: 'Pool', available: true, models: ['pool'], defaultModel: 'pool' },
      ],
      async *generate(context) {
        assert.equal(context.bot?.id, 'piteser')
        assert.equal(context.history[0]?.reply, 'Reply')
        assert.equal(context.taskOwners?.[0]?.name, 'Piteser')
        yield 'A new reply'
      },
    }
    const agent = new Agent(original, models, { connections: [], lookup: async () => [] })
    try {
      assert.equal(original.revision, 2)
      assert.equal(agent.snapshot().bots[0]?.model, 'pool')
      await agent.run({ ...ask('new', 'legacy'), ...codeo }, 'web', ignore)
      await agent.dispatch('remove', { type: 'bot.delete', id: 'reviewer' }, 'web')
      const bot = original.read('bot', 'planner')!
      const interrupted: Task = {
        ...task,
        botId: bot.id,
        work: { id: 'run', status: 'running', bot, startedAt: 10, approvalId: 'approval' },
      }
      original.commit(
        'slack:handoff',
        {
          type: 'approval.accepted',
          approval: {
            id: 'approval',
            createdAt: 1,
            taskId: task.id,
            source: 'slack',
            status: 'running',
            action: { kind: 'delegate', bot, title: task.title },
          },
        },
        { type: 'task.work_requested', task: interrupted },
      )
      original.commit('assignment:run', { type: 'task.work_started', task: interrupted })
    } finally {
      await agent.close()
    }
    const reopened = new Store(directory)
    const next = new Agent(reopened, models, { connections: [], lookup: async () => [] })
    try {
      assert.deepEqual(
        next.snapshot().bots.map((b) => b.name),
        ['Piteser', 'Planner'],
      )
      assert.match(reopened.read('task', task.id)?.work?.error ?? '', /restart/)
      assert.equal(reopened.read('approval', 'approval')?.status, 'failed')
      assert.equal(reopened.read('thread', 'legacy')?.botId, 'piteser')
      await assert.rejects(next.dispatch('handoff', delegate, 'slack'), status(409))
      assert.equal(reopened.list('task').length, 1)
    } finally {
      await next.close()
    }
  },
)

test('a stale recipient cannot receive a task after another device reassigns it or edits the bot', async (t) => {
  const { send, store, read, calls } = fixture(t)
  const expectedBot = store.read('bot', 'planner')!
  await send({ type: 'task.create', title: 'Delayed work', botId: 'planner' })
  const id = read().id
  const run = { type: 'task.run', id, expectedBot } as const
  await send({ type: 'task.assign', id, botId: 'reviewer' })
  await assert.rejects(send(run), status(409))
  await send({ type: 'task.assign', id, botId: 'planner' })
  for (const change of [{ name: 'Guide' }, { role: 'New role' }, { ...codeo }]) {
    await send({ ...expectedBot, ...change, type: 'bot.update' })
    await assert.rejects(send(run), status(409))
    await assert.rejects(send({ ...delegate, expectedBot }), status(409))
  }
  assert.equal(calls.length, 0)
  assert.equal(store.list('task').length, 1)
  assert.equal(read().work, undefined)
  const done = observe(store, 'task.reported')
  await send({ ...run, expectedBot: store.read('bot', 'planner')! })
  await done
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]?.selection, codeo)
})
