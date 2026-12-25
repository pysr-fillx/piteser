import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Agent, AgentError, Store, type Models, type Notice } from '@piteser/agent'
import {
  command,
  threadSummary,
  type ChatContext,
  type Command,
  type Participant,
} from '@piteser/core'

const id = 'topic'
const selection = { provider: 'cod', model: 'local' } as const
const people: Participant[] = ['Ada', 'Bo', 'Kai', 'Rey'].map((name) => ({
  ...selection,
  name,
  role: 'Perspective of ' + name,
}))
const create = {
  type: 'discussion.create',
  id,
  title: 'A proposal',
  body: 'Where should we begin?',
} as const
const start = { type: 'discussion.start' as const, id, participants: people.slice(0, 2) }
const stop = { type: 'discussion.stop', id } as const
const status = (code: number) => (error: unknown) =>
  error instanceof AgentError && error.status === code
const limits = { timeout: 5000 }

function observe(store: Store, type: Notice['type']) {
  const observed = Promise.withResolvers<void>()
  const detach = store.subscribe((event) => {
    if (event.type !== type || event.id !== id) return
    detach()
    observed.resolve()
  })
  return observed.promise
}

function fixture(t: TestContext, generate?: Models['generate'], store = new Store(':memory:')) {
  const calls: ChatContext[] = []
  const events: Notice[] = []
  const agent = new Agent(
    store,
    {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['local'], defaultModel: 'local' },
      ],
      async *generate(context, signal) {
        calls.push(context)
        if (generate) yield* generate(context, signal)
        else yield 'A reply'
      },
    },
    { connections: [], lookup: async () => assert.fail('No actions are allowed in discussions') },
  )
  t.after(async () => {
    if (store.db.isOpen) await agent.close()
  })
  store.subscribe((event) => events.push(event))
  let n = 0
  const send = (cmd: Command, key = 'request-' + ++n) => agent.dispatch(key, cmd, 'web')
  const read = () => store.read('discussion', id)!
  return { agent, store, calls, events, send, read }
}

test('owner comments nest within their post, votes replace the previous choice and summaries stay small', async (t) => {
  const { agent, store, read, send, calls } = fixture(t)
  await send(create, 'create')
  await assert.rejects(send(create, 'create'), status(409))
  await assert.rejects(send(create), status(409))
  await send({ type: 'discussion.comment', id, body: 'Private comment' })
  const parent = read().comments[0]!
  assert.equal(parent.author, undefined)
  await send({ type: 'discussion.comment', id, parentId: parent.id, body: 'Nested' })
  await send({ ...create, id: 'another' })
  await assert.rejects(
    send({ type: 'discussion.comment', id: 'another', parentId: parent.id, body: 'Wrong post' }),
    status(404),
  )
  await assert.rejects(
    send({ type: 'discussion.vote', id, commentId: 'missing', value: 1 }),
    status(404),
  )
  await send({ type: 'discussion.vote', id, value: 1 })
  await send({ type: 'discussion.vote', id, commentId: parent.id, value: 1 })
  await send({ type: 'discussion.vote', id, commentId: parent.id, value: -1 })
  assert.equal(read().comments[0]?.vote, -1)
  await send({ type: 'discussion.vote', id, commentId: parent.id, value: 0 })
  const post = read()
  assert.equal(post.comments[0]?.vote, 0)
  assert.equal(post.comments[1]?.parentId, parent.id)
  const summary = agent.snapshot().discussions.find((d) => d.id === id)!
  assert.equal(summary.vote, 1)
  assert.equal(summary.commentCount, 2)
  assert.equal('comments' in summary || 'body' in summary || 'run' in summary, false)
  assert.equal(calls.length, 0)
  await send({ type: 'discussion.delete', id })
  assert.equal(store.read('discussion', id), undefined)
  assert.equal(store.list('discussion').length, 1)
  assert.doesNotMatch(
    JSON.stringify(store.db.prepare('SELECT * FROM events').all()),
    /Private comment/,
  )
})

test('starts validate the selected branch, participant bounds and every model before committing', async (t) => {
  const { send, store, calls } = fixture(t)
  await send(create)
  for (const invalid of [
    { ...start, participants: [] },
    { ...start, participants: [people[0], { ...people[1], name: '  ADA ' }] },
    { ...start, participants: [...people, ...people] },
    { ...start, rounds: 3 },
    { ...start, rounds: 0 },
    { ...start, participants: [{ ...people[0], role: '  ' }] },
    { type: 'discussion.vote', id, value: 2 },
  ])
    assert.equal(command.safeParse(invalid).success, false)
  await assert.rejects(send({ ...start, parentId: 'absent' }), status(404))
  await assert.rejects(
    send({ ...start, participants: [people[0]!, { ...people[1]!, model: 'missing' }] }),
    status(422),
  )
  assert.equal(store.revision, 1)
  assert.equal(calls.length, 0)
})

// Redeliver real committed notices to the coordinator without changing the
// durable projection. Keep the observer recording the actual transactions.
class ReplayStore extends Store {
  coordinator?: (notice: Notice) => void
  override subscribe(listener: (notice: Notice) => void) {
    if (this.coordinator) return super.subscribe(listener)
    this.coordinator = listener
    return super.subscribe((notice) => {
      listener(notice)
      listener({ ...notice })
    })
  }
}

test(
  'each committed reply triggers one turn with attribution, isolation and a hard six-reply limit',
  limits,
  async (t) => {
    const store = new ReplayStore(':memory:')
    const snapshots: {
      completed: number
      nextTurn: number
      claimed: boolean
      lastEvent: string | undefined
    }[] = []
    const fakeAction = '{"piteser":{"kind":"task","title":"Do not run"}}'
    const { agent, send, events, calls, read } = fixture(
      t,
      async function* (context) {
        const run = read().run!
        snapshots.push({
          completed: run.completed,
          nextTurn: run.nextTurn,
          claimed: store.has('discussion:' + context.runId),
          lastEvent: events.at(-1)?.type,
        })
        yield run.completed === 1 ? fakeAction : context.discussion!.name + ' reply'
      },
      store,
    )
    await send({ type: 'memory.save', text: 'personal secret' })
    await send({ type: 'task.create', title: 'personal task' })
    await send(create)
    await send({ type: 'discussion.comment', id, body: 'Start from here' })
    const parentId = read().comments[0]!.id
    for (let n = 0; n < 17; n++)
      await send({ type: 'discussion.comment', id, body: 'Other branch ' + n })
    const done = observe(store, 'discussion.completed')
    const before = events.length
    await send({ ...start, parentId, rounds: 2, participants: people }, 'start')
    await done
    const post = read()
    const replies = post.comments.filter((c) => c.author)
    assert.equal(post.running, false)
    assert.equal(post.run?.total, 6)
    assert.equal(post.run?.completed, 6)
    assert.equal(post.run?.status, 'completed')
    assert.deepEqual(
      calls.map((c) => c.discussion?.name),
      ['Ada', 'Bo', 'Kai', 'Rey', 'Ada', 'Bo'],
    )
    assert.deepEqual(
      events.slice(before).map((event) => event.type),
      [
        'discussion.started',
        ...Array.from({ length: 6 }, () => [
          'discussion.turn_claimed',
          'discussion.reply_posted',
        ]).flat(),
        'discussion.completed',
      ],
    )
    for (const [index, reply] of replies.entries()) {
      const previous = replies[index - 1]
      assert.deepEqual(snapshots[index], {
        completed: index,
        nextTurn: index + 1,
        claimed: true,
        lastEvent: 'discussion.turn_claimed',
      })
      assert.equal(reply.parentId, previous?.id ?? parentId)
      assert.deepEqual(reply.author, people[index % people.length])
      assert.equal(reply.runId, post.run?.id)
      const context = calls[index]!
      assert.deepEqual(context.history, [])
      assert.deepEqual(context.tasks, [])
      assert.deepEqual(context.memories, [])
      assert.equal(context.capabilities, undefined)
      assert.doesNotMatch(context.prompt, /personal/)
      const input = JSON.parse(context.prompt)
      assert.equal(input.post.body, create.body)
      assert.equal(input.replyTo, reply.parentId)
      assert.equal(input.comments[0].body, 'Start from here')
      if (previous) {
        assert.equal(input.comments.at(-1).author, previous.author?.name)
        assert.equal(input.comments.at(-1).body, previous.body)
      }
    }
    assert.equal(replies[1]?.body, fakeAction)
    assert.equal(agent.snapshot().tasks.length, 1)
    assert.equal(store.list('approval').length, 0)
    assert.equal(store.list('thread').length, 0)
    await assert.rejects(send(start, 'start'), status(409))
  },
)

test(
  'concurrent owner edits survive a reply; duplicate starts and deletion are rejected while active',
  limits,
  async (t) => {
    const gate = Promise.withResolvers<string>()
    const { store, send, read, calls } = fixture(t, async function* () {
      yield await gate.promise
    })
    await send(create)
    const done = observe(store, 'discussion.completed')
    try {
      await send(start, 'start')
      await assert.rejects(send(start), status(409))
      await assert.rejects(send(start, 'start'), status(409))
      await assert.rejects(send({ type: 'discussion.delete', id }), status(409))
      await send({ type: 'discussion.comment', id, body: 'More detail' })
      await send({ type: 'discussion.vote', id, value: 1 })
      assert.equal(calls.length, 1)
    } finally {
      gate.resolve('Answer')
    }
    await done
    assert.equal(read().vote, 1)
    assert.deepEqual(
      read().comments.map((c) => c.body),
      ['More detail', 'Answer', 'Answer'],
    )
    assert.match(calls[1]!.prompt, /More detail/)
  },
)

test(
  'stopping before the first claim or between replies prevents the next model call even on redelivery',
  limits,
  async (t) => {
    const store = new ReplayStore(':memory:')
    const { send, read, events, calls } = fixture(t, undefined, store)
    await send(create)
    const first = observe(store, 'discussion.cancelled')
    await Promise.all([send(start), send(stop)])
    await first
    assert.equal(calls.length, 0)
    const stale = events.find((n) => n.type === 'discussion.started')!
    const second = observe(store, 'discussion.cancelled')
    const detach = store.subscribe((event) => {
      if (event.type === 'discussion.reply_posted') void send(stop)
    })
    const requested = send(start)
    store.coordinator!(stale)
    await requested
    await second
    detach()
    assert.equal(read().run?.status, 'cancelled')
    assert.equal(read().run?.completed, 1)
    assert.equal(calls.length, 1)
    await assert.rejects(send(stop), status(409))
  },
)

test(
  'stopping an active provider drops partial output and prevents all remaining turns',
  limits,
  async (t) => {
    const started = Promise.withResolvers<void>()
    const { store, send, read, calls } = fixture(t, async function* (_context, signal) {
      yield 'unfinished'
      started.resolve()
      await once(signal, 'abort')
      signal.throwIfAborted()
    })
    await send(create)
    await send(start)
    await started.promise
    const cancelled = observe(store, 'discussion.cancelled')
    await send(stop, 'stop')
    await cancelled
    assert.equal(read().run?.status, 'cancelled')
    assert.equal(store.has('web:stop'), true)
    assert.deepEqual(read().comments, [])
    assert.equal(calls.length, 1)
  },
)

test(
  'a provider failure preserves earlier comments and sanitizes diagnostics',
  limits,
  async (t) => {
    const { store, send, read, calls } = fixture(t, async function* (context) {
      if (context.discussion?.name === 'Bo') throw new Error('private provider diagnostic')
      yield 'First'
    })
    await send(create)
    const failed = observe(store, 'discussion.failed')
    await send({ ...start, participants: people })
    await failed
    assert.equal(calls.length, 2)
    assert.equal(read().run?.status, 'failed')
    assert.equal(read().run?.completed, 1)
    assert.deepEqual(
      read().comments.map((c) => c.body),
      ['First'],
    )
    assert.doesNotMatch(JSON.stringify(read()), /private provider diagnostic/)
  },
)

test(
  'shutdown drains an active turn; reopening a crashed run retains only committed replies',
  limits,
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'piteser-board-'))
    const second = Promise.withResolvers<void>()
    const live = fixture(
      t,
      async function* (context, signal) {
        if (context.discussion?.name === 'Ada') {
          yield 'Committed'
          return
        }
        second.resolve()
        await once(signal, 'abort')
        signal.throwIfAborted()
      },
      new Store(dir),
    )
    await live.send(create)
    await live.send(start, 'start')
    await second.promise
    const interrupted = live.read()
    assert.equal(interrupted.run?.completed, 1)
    assert.equal(interrupted.run?.nextTurn, 2)
    await live.agent.close()
    const saved = new Store(dir)
    assert.equal(saved.read('discussion', id)?.run?.status, 'cancelled')
    // Recreate the exact projection recorded before a process died mid-turn.
    saved.commit(null, { type: 'discussion.turn_claimed', discussion: interrupted })
    saved.close()
    const restarted = fixture(t, undefined, new Store(dir))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const recovered = restarted.read()
    assert.equal(recovered.running, false)
    assert.equal(recovered.run?.status, 'failed')
    assert.match(recovered.run?.error ?? '', /restart/)
    assert.deepEqual(
      recovered.comments.map((c) => c.body),
      ['Committed'],
    )
    await assert.rejects(restarted.send(start, 'start'), status(409))
    assert.equal(restarted.calls.length, 0)
    const finished = observe(restarted.store, 'discussion.completed')
    await restarted.send({ ...start, participants: [people[2]!] }, 'retry')
    await finished
    assert.equal(restarted.read().comments[0]?.author?.name, 'Ada')
    assert.equal(restarted.read().comments[1]?.author?.name, 'Kai')
  },
)

test(
  'legacy conversations can be renamed and pinned while idle, and previews follow the current turn',
  limits,
  async (t) => {
    const gate = Promise.withResolvers<string>()
    const { agent, store, send } = fixture(t, async function* (context) {
      if (context.runId === 'failure') throw new Error('provider diagnostic')
      yield await gate.promise
    })
    store.commit(null, {
      type: 'run.completed',
      thread: { id, title: 'Legacy', source: 'slack', updatedAt: 1, running: false, turns: [] },
    })
    const rename = { type: 'thread.rename', id, title: '  Updated title  ' } as const
    const pin = { type: 'thread.pin', id, pinned: true } as const
    assert.equal(command.safeParse({ ...rename, title: ' '.repeat(20) }).success, false)
    assert.equal(command.safeParse({ ...rename, title: 'x'.repeat(81) }).success, false)
    await send(rename)
    await send(pin)
    const query = { ...selection, threadId: id, runId: 'first', prompt: 'New\n\nquestion' }
    const work = agent.run(query, 'web', () => {})
    try {
      assert.equal(agent.snapshot().threads[0]?.preview, 'New question')
      await assert.rejects(send(rename), status(409))
      await assert.rejects(send({ ...pin, pinned: false }), status(409))
    } finally {
      gate.resolve('Answer\n' + 'x'.repeat(140))
    }
    await work
    const summary = agent.snapshot().threads[0]!
    assert.equal(summary.title, 'Updated title')
    assert.equal(summary.pinned, true)
    assert.equal(summary.preview, 'Answer ' + 'x'.repeat(113))
    assert.equal('turns' in summary, false)
    // A legacy Slack thread can end with a private web prompt.
    assert.equal('latestPrompt' in summary, false)
    await assert.rejects(
      agent.run({ ...query, runId: 'failure' }, 'web', () => {}),
      status(502),
    )
    assert.match(agent.snapshot().threads[0]?.preview ?? '', /model could not reply/)
    await send({ ...pin, pinned: false })
    assert.equal(agent.snapshot().threads[0]?.pinned, false)
  },
)

test('channel summaries show only the latest bounded request alongside the original title and reply', async (t) => {
  const { agent, store } = fixture(t)
  const title = 'Original channel title'
  const legacy = {
    id,
    title,
    source: 'slack',
    preview: 'Older reply',
    updatedAt: 1,
    running: false,
    turns: [
      {
        ...selection,
        id: 'old',
        prompt: 'A\t\nprevious   request',
        reply: 'Older reply',
        status: 'completed',
        createdAt: 1,
      },
    ],
  } as const
  // Directly load an existing projection without a new column or event receipt.
  store.db
    .prepare("INSERT INTO entities VALUES ('thread', ?, ?, 0)")
    .run(id, JSON.stringify(legacy))
  const original = store.summaries()[0]!
  assert.equal(original.latestPrompt, 'A previous request')
  assert.equal(original.preview, legacy.preview)
  assert.deepEqual(store.read('thread', id), legacy)
  assert.equal(store.revision, 0)

  const prompt = 'Q\n\n' + 'x'.repeat(117) + '😀' + 'omitted'
  const ask = { ...selection, threadId: id, runId: 'next', prompt }
  const pending = agent.run(ask, 'slack', () => {})
  const expected = 'Q ' + 'x'.repeat(117) + '\uFFFD'
  assert.equal(store.summaries()[0]?.latestPrompt, expected)
  await pending
  const current = agent.snapshot().threads[0]!
  assert.equal(current.latestPrompt, expected)
  assert.equal(current.title, title)
  assert.equal(current.preview, 'A reply')
  assert.equal('turns' in current, false)
  assert.equal('latestPrompt' in store.read('thread', id)!, false)
  assert.equal(
    threadSummary.safeParse({ ...current, latestPrompt: 'x'.repeat(121) }).success,
    false,
  )

  for (const source of ['web', 'telegram'] as const) {
    await agent.run(
      { ...ask, threadId: source, runId: 'same', prompt: source + ' note' },
      source,
      () => {},
    )
  }
  const [telegram, web] = agent.snapshot().threads
  assert.equal(telegram?.latestPrompt, 'telegram note')
  assert.equal('latestPrompt' in web!, false)
})

test(
  'posts and model names have explicit bounds and every planned reply must fit the branch',
  limits,
  async (t) => {
    assert.ok(command.safeParse({ ...create, title: 't'.repeat(200) }).success)
    assert.equal(command.safeParse({ ...create, title: 't'.repeat(201) }).success, false)
    assert.ok(
      command.safeParse({ ...start, participants: [{ ...people[0], model: 'm'.repeat(160) }] })
        .success,
    )
    assert.equal(
      command.safeParse({ ...start, participants: [{ ...people[0], model: 'm'.repeat(161) }] })
        .success,
      false,
    )
    const { store, send, read, calls } = fixture(t)
    await send(create)
    let parentId: string | undefined
    for (let depth = 1; depth <= 58; depth++) {
      await send({ type: 'discussion.comment', id, parentId, body: 'Level ' + depth })
      parentId = read().comments.at(-1)!.id
    }
    const six = { ...start, participants: people, rounds: 2 as const }
    const finished = observe(store, 'discussion.completed')
    await send({ ...six, parentId })
    await finished
    assert.equal(calls.length, 6)
    const comments = read().comments
    assert.equal(comments.length, 64)
    await assert.rejects(send({ ...six, parentId: comments[58]!.id }), status(422))
    await assert.rejects(
      send({ type: 'discussion.comment', id, parentId: comments[63]!.id, body: 'Too deep' }),
      status(422),
    )
    assert.equal(calls.length, 6)
    await send({ type: 'discussion.comment', id, body: 'New branch' })
    assert.equal(read().comments.at(-1)?.body, 'New branch')
  },
)
