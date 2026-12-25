import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Agent, Store, type Models } from '@piteser/agent'
import type { ChatContext, Command, Source } from '@piteser/core'

const model = { provider: 'cod', model: 'local' } as const
const ignore = () => {}

function workspace(t: TestContext, generate?: Models['generate'], directory = ':memory:') {
  const store = new Store(directory)
  const calls: ChatContext[] = []
  const agent = new Agent(
    store,
    {
      providers: () => [
        {
          id: 'cod',
          label: 'Local',
          available: true,
          models: ['local'],
          defaultModel: 'local',
          attachmentTypes: { local: ['text/plain'] },
        },
      ],
      async *generate(context, signal) {
        calls.push(context)
        if (generate) yield* generate(context, signal)
        else yield 'Noted.'
      },
    },
    { connections: [], lookup: async () => assert.fail('Unexpected lookup') },
  )
  t.after(async () => {
    if (store.db.isOpen) await agent.close()
  })
  const run = (prompt: string, threadId: string = randomUUID(), source: Source = 'web') =>
    agent.run({ ...model, prompt, runId: randomUUID(), threadId }, source, ignore)
  const dispatch = (command: Command) => agent.dispatch(randomUUID(), command, 'web')
  return { agent, store, calls, run, dispatch }
}

test('a private clarification is learned with its turn and recalled across chats after 100 newer notes', async (t) => {
  const { agent, store, run, calls, dispatch } = workspace(t)
  const prompt =
    'Actually Piteser should know that\n1. Harbor is our app\n2. Event means a public announcement\n3. Delta is one exchange in our app'
  const seen: string[] = []
  const stop = store.subscribe((notice) => {
    seen.push(notice.type)
    if (notice.type === 'run.completed' && store.list('memory').length === 1)
      seen.push('already visible')
  })
  const turn = await run(prompt, 'product')
  stop()
  assert.deepEqual(seen, ['run.started', 'run.completed', 'already visible', 'memory.saved'])
  const note = store.list('memory')[0]!
  assert.deepEqual(turn.learnedMemoryIds, [note.id])
  assert.equal(
    note.text,
    'Harbor is our app. Event means a public announcement. Delta is one exchange in our app.',
  )
  assert.deepEqual(note.learned, {
    source: 'web',
    threadId: 'product',
    turnId: turn.id,
    startRevision: 1,
  })
  assert.equal(calls[0]?.learning, true)
  assert.equal(agent.snapshot().automaticMemory, true)
  assert.deepEqual(store.list('approval'), [])
  for (let i = 0; i < 100; i++) await dispatch({ type: 'memory.save', text: 'Garden plot ' + i })
  assert.equal(store.list('memory').at(-1)?.id, note.id)
  await run('Help with Delta event posting to Harbor', 'slack-thread', 'slack')
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1]?.history, [])
  assert.deepEqual(calls[1]?.memories, [note.text])
  assert.equal((await run(prompt, 'repeat', 'telegram')).learnedMemoryIds, undefined)
  assert.equal(store.list('memory').length, 101)
  await dispatch({ type: 'thread.delete', id: 'product' })
  assert.equal(store.read('memory', note.id), undefined)
  await run('Help with Delta event posting to Harbor')
  assert.deepEqual(calls.at(-1)?.memories, [])
  assert.doesNotMatch(JSON.stringify(store.db.prepare('SELECT * FROM events').all()), /Harbor/)
})

test('edits belong to the owner and stale receipts cannot delete a replacement', async (t) => {
  const { store, run, dispatch, calls } = workspace(t)
  const first = await run('Event means a webhook.', 'first')
  const id = first.learnedMemoryIds![0]!
  const correction = 'By event I mean an announcement.'
  const second = await run(correction, 'second', 'slack')
  assert.deepEqual(second.learnedMemoryIds, [id])
  assert.equal(store.list('memory').length, 1)
  assert.equal(store.read('memory', id)?.learned?.source, 'slack')
  await assert.rejects(dispatch({ type: 'memory.forget', id, learnedTurnId: first.id }), {
    status: 409,
  })
  await assert.rejects(
    dispatch({ type: 'memory.update', id, expected: first.prompt, text: 'Stale' }),
    { status: 409 },
  )
  await dispatch({ type: 'thread.delete', id: 'first' })
  const owner = 'Event means an in-app notice.'
  await dispatch({ type: 'memory.update', id, expected: correction, text: owner })
  await assert.rejects(dispatch({ type: 'memory.forget', id, expected: correction }), {
    status: 409,
  })
  await assert.rejects(dispatch({ type: 'memory.forget', id, learnedTurnId: second.id }), {
    status: 409,
  })
  assert.equal(store.read('memory', id)?.learned, undefined)
  await dispatch({ type: 'thread.delete', id: 'second' })
  assert.equal((await run('Event means a different thing.')).learnedMemoryIds, undefined)
  await run('Draft the event')
  assert.deepEqual(calls.at(-1)?.memories, [owner])
  assert.equal(store.list('memory').length, 1)
  await dispatch({ type: 'memory.forget', id, expected: owner })
  assert.deepEqual(store.list('memory'), [])
})

test('a persisted pause and the index both survive reopening a workspace', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'piteser-memory-'))
  try {
    const first = workspace(t, undefined, dir)
    await first.run('Lighthouse is our app.')
    await first.dispatch({ type: 'memory.automatic', enabled: false })
    await first.agent.close()
    const next = workspace(t, undefined, dir)
    assert.equal(next.agent.snapshot().automaticMemory, false)
    await next.run('Lighthouse is our website.')
    assert.deepEqual(next.calls[0]?.memories, ['Lighthouse is our app.'])
    assert.equal(next.calls[0]?.learning, undefined)
    assert.equal(next.store.list('memory').length, 1)
    await next.dispatch({ type: 'memory.automatic', enabled: true })
    await next.run('Beacon is our app.')
    assert.equal(next.store.list('memory').length, 2)
    await next.agent.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a pause or forget takes precedence over a pending reply', async (t) => {
  const gate = Promise.withResolvers<string>()
  const { run, dispatch, store } = workspace(t, async function* ({ threadId }) {
    yield threadId === 'slow' ? await gate.promise : 'Okay.'
  })
  const older = run('Orion is our app.', 'slow')
  try {
    const first = await run('Orion is our app.')
    await dispatch({ type: 'memory.forget', id: first.learnedMemoryIds![0]! })
  } finally {
    gate.resolve('Okay.')
  }
  assert.equal((await older).learnedMemoryIds, undefined)
  assert.deepEqual(store.list('memory'), [])
  const pending = run('Vega is our app.')
  await dispatch({ type: 'memory.automatic', enabled: false })
  await dispatch({ type: 'memory.automatic', enabled: true })
  assert.equal((await pending).learnedMemoryIds, undefined)
  assert.deepEqual(store.list('memory'), [])
})

test('concurrent corrections are ordered by the originating message, independent of reply order', async (t) => {
  const gate = Promise.withResolvers<string>()
  const { run, store } = workspace(t, async function* ({ threadId }) {
    yield threadId === 'slow' ? await gate.promise : 'Okay.'
  })
  const pending = run('Launch means a preview.', 'slow')
  const latest = 'Launch means general availability.'
  try {
    await run(latest)
  } finally {
    gate.resolve('Done.')
  }
  assert.equal((await pending).learnedMemoryIds, undefined)
  assert.deepEqual(
    store.list('memory').map((note) => note.text),
    [latest],
  )
})

test('failed, cancelled, specialist and file turns never teach Piteser facts', async (t) => {
  const { agent, store, run, calls } = workspace(t, async function* ({ threadId }) {
    if (threadId === 'failure') throw new Error('Provider failed')
    yield 'Echo is our app.'
  })
  const prompt = 'Harbor is our product.'
  await assert.rejects(run(prompt, 'failure'), { status: 502 })
  const cancel = new AbortController()
  const input = { ...model, prompt, threadId: 'chat', runId: 'cancel' }
  await assert.rejects(
    agent.run(input, 'web', () => cancel.abort(), cancel.signal),
    { status: 409 },
  )
  await agent.run(
    { ...input, threadId: 'other', runId: 'specialist', botId: 'planner' },
    'web',
    ignore,
  )
  const file = agent.files.upload(
    { name: 'notes.txt', type: 'text/plain', bytes: Buffer.from(prompt) },
    'web',
    'owner',
  )
  await agent.run(
    { ...input, runId: 'file', attachmentIds: [file.id] },
    'web',
    ignore,
    undefined,
    'owner',
  )
  await run('Hello')
  assert.ok(calls.slice(2).every((c) => !c.learning))
  assert.deepEqual(store.list('memory'), [])
})

test('a model suggestion still requires approval and the resulting note is indexed immediately', async (t) => {
  const { store, run, dispatch, calls } = workspace(t, async function* ({ threadId }) {
    yield threadId === 'suggestion'
      ? '{"piteser":{"kind":"memory","text":"Orion is a tool."}}'
      : 'Okay.'
  })
  const turn = await run('Orion is our app.', 'suggestion')
  assert.equal(turn.learnedMemoryIds, undefined)
  assert.deepEqual(store.list('memory'), [])
  await dispatch({ type: 'approval.decide', id: turn.approvalId!, approve: true })
  await dispatch({ type: 'thread.delete', id: 'suggestion' })
  assert.equal(store.list('memory')[0]?.learned, undefined)
  await run('Explain Orion')
  assert.deepEqual(calls.at(-1)?.memories, ['Orion is a tool.'])
})

test('owner edits win over concurrent automatic corrections and repeated messages', async (t) => {
  const { run, store, dispatch } = workspace(t)
  const original = 'Launch means a preview.'
  const learned = await run(original)
  const revised = 'Launch means the public release.'
  const pending = run('By launch I mean the pilot.')
  await dispatch({
    type: 'memory.update',
    id: learned.learnedMemoryIds![0]!,
    expected: original,
    text: revised,
  })
  assert.equal((await pending).learnedMemoryIds, undefined)
  assert.equal((await run('LAUNCH means the public release')).learnedMemoryIds, undefined)
  assert.deepEqual(
    store.list('memory').map((note) => note.text),
    [revised],
  )
})
