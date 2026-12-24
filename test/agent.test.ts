import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import { Agent, AgentError, Store, type Connectors, type Models, type Notice } from '@piteser/agent'
import type { Approval, Ask, ChatContext, ResultItem, Thread } from '@piteser/core'

const ignore = () => {}
const status = (code: number) => (error: unknown) =>
  error instanceof AgentError && error.status === code
const ask = (runId: string, threadId = runId, prompt = 'hello'): Ask => ({
  runId,
  threadId,
  prompt,
  provider: 'cod',
  model: 'test-model',
})

function fixture(
  t: TestContext,
  options: {
    store?: Store
    generate?: Models['generate']
    lookup?: Connectors['lookup']
  } = {},
) {
  const store = options.store ?? new Store(':memory:')
  const calls: ChatContext[] = []
  const agent = new Agent(
    store,
    {
      providers: () => [
        {
          id: 'cod',
          label: 'Test',
          available: true,
          models: ['test-model'],
          defaultModel: 'test-model',
        },
      ],
      async *generate(context, signal) {
        calls.push(context)
        if (options.generate) yield* options.generate(context, signal)
        else yield 'answer'
      },
    },
    {
      connections: [{ id: 'github', available: true, description: 'Public issues and PRs' }],
      lookup: options.lookup ?? (async () => assert.fail('Unexpected external lookup')),
    },
  )
  t.after(() => agent.close())
  return { store, agent, calls }
}

test('store rolls back the receipt, journal and projections, then isolates failing subscribers', (t) => {
  const { store } = fixture(t)
  const task = { id: 'one', title: 'Private task', done: false, createdAt: 1 }
  const memory = { id: 'two', text: 'Private memory', createdAt: 2 }
  const seen: { notice: Notice; revision: number; memory: string | undefined }[] = []
  let failures = 0
  store.subscribe(() => {
    failures++
    throw new Error('broken subscriber')
  })
  store.subscribe((notice) =>
    seen.push({ notice, revision: store.revision, memory: store.read('memory', memory.id)?.text }),
  )
  assert.throws(() =>
    store.commit(
      'web:both',
      { type: 'task.created', task },
      { type: 'memory.saved', memory: { ...memory, text: '' } },
    ),
  )
  assert.equal(store.revision, 0)
  assert.equal(store.has('web:both'), false)
  assert.deepEqual(store.list('task'), [])
  assert.deepEqual(seen, [])
  assert.equal(failures, 0)
  store.commit('web:both', { type: 'task.created', task }, { type: 'memory.saved', memory })
  assert.equal(failures, 1)
  assert.deepEqual(seen, [
    {
      notice: { type: 'task.created', id: task.id, revision: 1 },
      revision: 2,
      memory: memory.text,
    },
    {
      notice: { type: 'memory.saved', id: memory.id, revision: 2 },
      revision: 2,
      memory: memory.text,
    },
  ])
  assert.throws(() => store.commit('web:both', { type: 'task.deleted', id: task.id }), status(409))
  assert.deepEqual(store.read('task', task.id), task)
  assert.equal(store.revision, 2)
  assert.doesNotMatch(JSON.stringify(store.db.prepare('SELECT * FROM events').all()), /Private/)
})

test('commands and runs share a durable receipt within each source', async (t) => {
  const { agent, store, calls } = fixture(t)
  const command = { type: 'task.create', title: 'Review' } as const
  const results = await Promise.allSettled([
    agent.dispatch('shared', command, 'web'),
    agent.dispatch('shared', command, 'web'),
    agent.dispatch('shared', command, 'slack'),
  ])
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'rejected', 'fulfilled'],
  )
  assert.equal(store.list('task').length, 2)
  await assert.rejects(agent.run(ask('shared'), 'web', ignore), status(409))
  await agent.run(ask('shared'), 'telegram', ignore)
  await assert.rejects(agent.dispatch('shared', command, 'telegram'), status(409))
  assert.equal(calls.length, 1)
})

test('the agent serializes each conversation and limits concurrent model work', async (t) => {
  const gate = Promise.withResolvers<string>()
  const { agent, store, calls } = fixture(t, {
    async *generate() {
      yield await gate.promise
    },
  })
  const first = agent.run(ask('one', 'chat'), 'web', ignore)
  const waiters = [first]
  try {
    await assert.rejects(agent.run(ask('two', 'chat'), 'web', ignore), status(409))
    await assert.rejects(agent.run(ask('one', 'other'), 'web', ignore), status(409))
    waiters.push(
      agent.run(ask('two'), 'slack', ignore),
      agent.run(ask('three'), 'telegram', ignore),
      agent.run(ask('four'), 'web', ignore),
    )
    await assert.rejects(agent.run(ask('five'), 'web', ignore), status(429))
    assert.equal(store.has('web:five'), false)
    assert.equal(calls.length, 4)
  } finally {
    gate.resolve('done')
    await Promise.all(waiters)
  }
  await agent.run(ask('five', 'chat', 'follow up'), 'web', ignore)
  assert.deepEqual(calls.at(-1)?.history, [{ prompt: 'hello', reply: 'done' }])
})

test('streamed proposals require an explicit decision and commit together with the final turn', async (t) => {
  const { agent, store } = fixture(t, {
    async *generate() {
      yield '   { "pite'
      yield 'ser": {"kind":"task",'
      yield '"title":"Call Mira"}}'
    },
  })
  const deltas: string[] = []
  const events: string[] = []
  const published: string[] = []
  store.subscribe((event) => {
    events.push(event.type)
    if (event.type === 'run.completed') published.push(...store.list('approval').map((a) => a.id))
  })
  const turn = await agent.run(ask('one', 'chat'), 'telegram', (delta) => deltas.push(delta))
  const approval = store.list('approval')[0]!
  assert.equal(approval.status, 'pending')
  assert.equal(approval.source, 'telegram')
  assert.equal(approval.threadId, 'chat')
  assert.equal(turn.approvalId, approval.id)
  assert.deepEqual(published, [approval.id])
  assert.deepEqual(deltas, [turn.reply])
  assert.match(turn.reply, /approve/)
  assert.doesNotMatch(turn.reply, /piteser/)
  assert.deepEqual(store.list('task'), [])
  await agent.dispatch('yes', { type: 'approval.decide', id: approval.id, approve: true }, 'web')
  assert.deepEqual(
    store.list('task').map((item) => item.title),
    ['Call Mira'],
  )
  assert.deepEqual(events, [
    'run.started',
    'run.completed',
    'approval.requested',
    'approval.accepted',
    'task.created',
    'action.completed',
  ])
})

test('examples, malformed proposals and extra fields stay ordinary model text', async (t) => {
  const { agent, store } = fixture(t, {
    async *generate(ctx) {
      yield ctx.prompt
    },
  })
  const proposal = '{"piteser":{"kind":"memory","text":"value"}}'
  const outputs = [
    'Example ' + proposal,
    proposal.slice(0, -1),
    proposal.slice(0, -1) + ',"force":true}',
    '{"piteser":{"kind":"memory","text":"value","force":true}}',
  ]
  for (const [index, output] of outputs.entries()) {
    const turn = await agent.run(ask(String(index), 'chat', output), 'web', ignore)
    assert.equal(turn.reply, output)
    assert.equal(turn.approvalId, undefined)
  }
  assert.deepEqual(store.list('approval'), [])
  assert.deepEqual(store.list('memory'), [])
})

test('a lookup is claimed before I/O so simultaneous approval requests cannot repeat it', async (t) => {
  const gate = Promise.withResolvers<ResultItem[]>()
  let calls = 0
  const { agent, store } = fixture(t, {
    lookup: () => {
      calls++
      return gate.promise
    },
  })
  await agent.dispatch(
    'request',
    { type: 'lookup.request', service: 'gmail', query: 'receipt' },
    'web',
  )
  assert.equal(calls, 0)
  const id = store.list('approval')[0]!.id
  const command = { type: 'approval.decide', id, approve: true } as const
  const first = agent.dispatch('accept', command, 'slack')
  try {
    assert.equal(store.read('approval', id)?.status, 'running')
    assert.equal(store.has('slack:accept'), true)
    await assert.rejects(agent.dispatch('accept', command, 'slack'), status(409))
    await assert.rejects(agent.dispatch('new', command, 'telegram'), status(409))
    assert.equal(calls, 1)
  } finally {
    gate.resolve([{ title: 'Receipt' }])
  }
  assert.equal(await first, 'Receipt')
  assert.equal(store.read('approval', id)?.status, 'completed')
  assert.deepEqual(store.read('approval', id)?.results, [{ title: 'Receipt' }])
})

test('startup marks interrupted runs and accepted lookups failed without resubmitting them', async (t) => {
  const store = new Store(':memory:')
  const approval: Approval = {
    id: 'accepted',
    createdAt: 1,
    status: 'running',
    source: 'slack',
    action: { kind: 'search', service: 'github', query: 'project' },
  }
  const thread: Thread = {
    id: 'chat',
    title: 'Conversation',
    source: 'web',
    updatedAt: 2,
    running: true,
    turns: [
      {
        id: 'run',
        status: 'running',
        createdAt: 2,
        prompt: 'Question',
        reply: '',
        provider: 'cod',
        model: 'test-model',
      },
    ],
  }
  store.commit('slack:accept', { type: 'approval.accepted', approval })
  store.commit('web:run', { type: 'run.started', thread })
  store.commit('web:other', {
    type: 'approval.requested',
    approval: { ...approval, id: 'other', status: 'pending' },
  })
  let lookups = 0
  const { agent, calls } = fixture(t, {
    store,
    lookup: async () => {
      lookups++
      return []
    },
  })
  assert.equal(store.read('approval', approval.id)?.status, 'failed')
  assert.equal(store.read('approval', 'other')?.status, 'pending')
  const recovered = store.read('thread', thread.id)!
  assert.equal(recovered.running, false)
  assert.equal(recovered.turns[0]?.status, 'failed')
  await assert.rejects(agent.run(ask('run', 'chat'), 'web', ignore), status(409))
  await assert.rejects(
    agent.dispatch('retry', { type: 'approval.decide', id: approval.id, approve: true }, 'web'),
    status(409),
  )
  assert.equal(calls.length, 0)
  assert.equal(lookups, 0)
  await agent.run(ask('new', 'chat'), 'web', ignore)
  assert.deepEqual(calls[0]?.history, [])
})

test('pre-aborted requests and unavailable models never send a prompt or create a thread', async (t) => {
  const { agent, store, calls } = fixture(t)
  await assert.rejects(agent.run(ask('stop'), 'web', ignore, AbortSignal.abort()), status(409))
  await assert.rejects(agent.run({ ...ask('invalid'), model: 'other' }, 'web', ignore), status(422))
  assert.deepEqual(calls, [])
  assert.equal(store.revision, 0)
})

test(
  'only one active run can own a run ID and another owner client can cancel it',
  { timeout: 4000 },
  async (t) => {
    const started = Promise.withResolvers<void>()
    const { agent, store } = fixture(t, {
      async *generate(_context, signal) {
        yield 'discard this partial answer'
        started.resolve()
        await once(signal, 'abort')
        signal.throwIfAborted()
      },
    })
    const pending = agent.run(ask('run', 'chat'), 'slack', ignore)
    const result = assert.rejects(pending, status(409))
    await started.promise
    await assert.rejects(agent.run(ask('run', 'other'), 'telegram', ignore), status(409))
    await assert.rejects(
      agent.dispatch('remove', { type: 'thread.delete', id: 'chat' }, 'web'),
      status(409),
    )
    await agent.dispatch('stop', { type: 'run.cancel', id: 'run' }, 'web')
    await result
    assert.equal(store.has('web:stop'), true)
    const stopped = store.read('thread', 'chat')!
    assert.equal(stopped.running, false)
    assert.equal(stopped.turns[0]?.status, 'cancelled')
    assert.doesNotMatch(JSON.stringify(stopped), /discard this/)
    await assert.rejects(
      agent.dispatch('stop', { type: 'task.create', title: 'Duplicate' }, 'web'),
      status(409),
    )
  },
)

test('model and service failures hide provider details and exclude failed turns from history', async (t) => {
  const secret = 'private-provider-diagnostic'
  const { agent, store, calls } = fixture(t, {
    async *generate({ prompt }) {
      if (prompt === 'error') throw new Error(secret)
      yield prompt === 'empty' ? '   ' : prompt === 'oversize' ? 'x'.repeat(64001) : 'safe answer'
    },
    lookup: async () => {
      throw new Error(secret)
    },
  })
  await agent.run(ask('first', 'chat', 'first question'), 'web', ignore)
  for (const prompt of ['error', 'empty', 'oversize']) {
    await assert.rejects(
      agent.run(ask(prompt, 'chat', prompt), 'web', ignore),
      (error: unknown) =>
        error instanceof AgentError && error.status === 502 && !error.message.includes(secret),
    )
    assert.equal(store.read('thread', 'chat')?.turns.at(-1)?.status, 'failed')
  }
  await agent.run(ask('last', 'chat', 'another question'), 'web', ignore)
  assert.deepEqual(calls.at(-1)?.history, [{ prompt: 'first question', reply: 'safe answer' }])
  await agent.dispatch(
    'lookup',
    { type: 'lookup.request', service: 'notion', query: 'notes' },
    'web',
  )
  const id = store.list('approval')[0]!.id
  const reply = await agent.dispatch(
    'accept',
    { type: 'approval.decide', id, approve: true },
    'telegram',
  )
  assert.equal(store.read('approval', id)?.status, 'failed')
  assert.ok(!reply.includes(secret))
  assert.ok(!JSON.stringify([agent.snapshot(), store.read('thread', 'chat')]).includes(secret))
})

test('forgetting a memory removes its contents from storage and subsequent model context', async (t) => {
  const { agent, store, calls } = fixture(t)
  await agent.dispatch('remember', { type: 'memory.save', text: 'private preference' }, 'telegram')
  await agent.dispatch('task', { type: 'task.create', title: 'Complete this' }, 'web')
  await agent.run(ask('before'), 'web', ignore)
  assert.deepEqual(calls[0]?.memories, ['private preference'])
  assert.deepEqual(calls[0]?.tasks, ['Complete this'])
  await agent.dispatch('forget', { type: 'memory.forget', id: store.list('memory')[0]!.id }, 'web')
  await agent.dispatch(
    'done',
    { type: 'task.set', id: store.list('task')[0]!.id, done: true },
    'web',
  )
  await agent.run(ask('after'), 'telegram', ignore)
  assert.deepEqual(calls[1]?.memories, [])
  assert.deepEqual(calls[1]?.tasks, [])
  assert.doesNotMatch(
    JSON.stringify(store.db.prepare('SELECT * FROM entities').all()),
    /private preference/,
  )
  assert.doesNotMatch(
    JSON.stringify(store.db.prepare('SELECT * FROM events').all()),
    /private preference|Complete this/,
  )
})

test('a model cannot propose an unavailable search even after an earlier turn recommended it', async (t) => {
  const { agent, store, calls } = fixture(t, {
    async *generate({ prompt }) {
      if (prompt === 'check slack') yield 'I could try Gmail.'
      else yield JSON.stringify({ piteser: { kind: 'search', service: 'gmail', query: 'private' } })
    },
  })
  await agent.run(ask('first', 'chat', 'check slack'), 'web', ignore)
  const chunks: string[] = []
  const retry = await agent.run(ask('retry', 'chat', 'check again'), 'web', (text) =>
    chunks.push(text),
  )
  assert.deepEqual(calls[1]?.capabilities, { slack: false, telegram: false, search: ['github'] })
  assert.deepEqual(chunks, ['That search service is not connected on this server.'])
  assert.equal(retry.reply, chunks[0])
  assert.equal(retry.approvalId, undefined)
  assert.deepEqual(store.list('approval'), [])
})

test('conversation deletion waits for running lookups then purges only its own approval history', async (t) => {
  const gate = Promise.withResolvers<ResultItem[]>()
  const { agent, store } = fixture(t, {
    async *generate(context) {
      yield JSON.stringify({
        piteser: { kind: 'search', service: 'github', query: context.prompt },
      })
    },
    lookup: () => gate.promise,
  })
  const turn = await agent.run(ask('run1', 'chat', 'private query'), 'slack', ignore)
  const other = await agent.run(ask('run2', 'other', 'unrelated'), 'web', ignore)
  const pending = await agent.run(ask('run3', 'chat', 'private next'), 'web', ignore)
  const approvalId = turn.approvalId!
  const accepting = agent.dispatch(
    'accept',
    { type: 'approval.decide', id: approvalId, approve: true },
    'web',
  )
  const remove = { type: 'thread.delete', id: 'chat' } as const
  try {
    await assert.rejects(agent.dispatch('delete', remove, 'web'), status(409))
  } finally {
    gate.resolve([{ title: 'private result' }])
    await accepting
  }
  await agent.dispatch('delete', remove, 'web')
  assert.equal(store.read('thread', 'chat'), undefined)
  assert.deepEqual(
    store.list('approval').map((a) => a.id),
    [other.approvalId],
  )
  assert.equal(store.read('thread', 'other')?.turns.length, 1)
  assert.doesNotMatch(JSON.stringify(store.db.prepare('SELECT * FROM entities').all()), /private/)
  assert.doesNotMatch(JSON.stringify(store.db.prepare('SELECT * FROM events').all()), /private/)
  await assert.rejects(
    agent.dispatch(
      'late',
      { type: 'approval.decide', id: pending.approvalId!, approve: true },
      'telegram',
    ),
    status(409),
  )
})
