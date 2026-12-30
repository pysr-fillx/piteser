import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Agent, Store, type Models } from '@piteser/agent'
import type {
  ChatContext,
  Command,
  MemoryHistoryPreview,
  Source,
  Thread,
  Turn,
} from '@piteser/core'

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

// A retained chat and the same metadata-only receipts that predate learning.
function archived(
  store: Store,
  prompt: string,
  options: { source?: Source; sender?: Source | null; botId?: string; turn?: Partial<Turn> } = {},
) {
  const turn: Turn = {
    ...model,
    id: randomUUID(),
    createdAt: 123,
    prompt,
    status: 'completed',
    reply: 'OnlyBot is our app.',
    ...options.turn,
  }
  const thread: Thread = {
    id: randomUUID(),
    title: 'Private',
    source: options.source ?? 'web',
    botId: options.botId,
    updatedAt: turn.createdAt,
    running: false,
    turns: [turn],
  }
  const sender = options.sender === undefined ? thread.source : options.sender
  store.commit(sender && sender + ':' + turn.id, {
    type: 'run.started',
    thread: { ...thread, running: true, turns: [{ ...turn, status: 'running', reply: '' }] },
  })
  const startRevision = store.revision
  store.commit(null, { type: 'run.completed', thread })
  return { thread, turn, startRevision }
}

const selection = (preview: MemoryHistoryPreview) => ({
  type: 'memory.import' as const,
  revision: preview.revision,
  ids: preview.candidates.map((item) => item.id),
})

test('past chat review checks only attributable paired owner prompts and never asks a model', (t) => {
  const { agent, store, calls } = workspace(t)
  archived(store, 'Web is our app.')
  archived(store, 'เราใช้ Linear สำหรับติดตามงาน')
  archived(store, 'What is our app?')
  archived(store, 'My password is a secret.')
  archived(store, '“Quoted is our app.”')
  archived(store, 'I prefer quiet mode but do not save this.')
  archived(store, 'I like short answers for today.')
  for (const source of ['slack', 'telegram'] as const) {
    archived(store, 'External is our app.', { source })
    archived(store, 'Other is our app.', { sender: source })
    archived(store, 'Mixed is our app.', { source, sender: 'web' })
  }
  archived(store, 'Missing is our app.', { sender: null })
  archived(store, 'Specialist is our app.', { botId: 'planner' })
  const ambiguous = archived(store, 'Ambiguous is our app.')
  store.commit('slack:' + ambiguous.turn.id, { type: 'run.started', thread: ambiguous.thread })
  for (const turn of [
    { approvalId: 'proposal' },
    { learnedMemoryIds: ['forgotten'] },
    { reply: 'That specialist is unavailable. Choose another bot.' },
    { reply: 'That search service is not connected on this server.' },
    { status: 'failed' },
    { status: 'cancelled' },
    { status: 'running' },
    { memoryReviewable: false },
    { attachments: [{ id: randomUUID(), name: 'x.txt', size: 1, type: 'text/plain' }] },
  ] satisfies Partial<Turn>[])
    archived(store, 'Excluded is our app.', { turn })
  const before = store.revision
  const preview = agent.memoryHistory()
  assert.equal(preview.checked, 7)
  assert.deepEqual(
    preview.candidates.map((c) => c.text),
    ['Web is our app.', 'เราใช้ Linear สำหรับติดตามงาน'],
  )
  assert.deepEqual(Object.keys(preview.candidates[0]!).sort(), [
    'createdAt',
    'id',
    'source',
    'text',
  ])
  assert.deepEqual(agent.memoryHistory(), preview)
  assert.equal(store.revision, before)
  assert.equal(store.list('memory').length, 0)
  assert.equal(calls.length, 0)
})

test('history keeps the newest definition by origin and preserves both saved and learned meanings', async (t) => {
  const { agent, store, dispatch, calls, run } = workspace(t)
  archived(store, 'Harbor is our app.')
  archived(store, 'By launch I mean a pilot.', { turn: { createdAt: 99999 } })
  archived(store, 'Event means a webhook.')
  archived(store, 'Release means a rehearsal.')
  archived(store, 'Orchid is our website.')
  const duplicate = archived(store, 'HARBOR is our app')
  const newest = archived(store, 'Launch means general availability.')
  await dispatch({ type: 'memory.save', text: 'By event I mean an announcement.' })
  await dispatch({ type: 'memory.save', text: 'ORCHID is our website' })
  await run('Release means a public launch.')
  const preview = agent.memoryHistory()
  assert.deepEqual(
    preview.candidates.map((c) => c.text),
    [duplicate.turn.prompt, newest.turn.prompt],
  )
  const originals = store.summaries()
  await dispatch(selection(preview))
  assert.deepEqual(store.summaries(), originals)
  assert.equal(calls.length, 1)
  const note = store.list('memory')[0]!
  assert.deepEqual(note.learned, {
    source: 'web',
    threadId: newest.thread.id,
    turnId: newest.turn.id,
    startRevision: newest.startRevision,
    key: 'definition:launch',
  })
  assert.deepEqual(agent.memoryHistory().candidates, [])
  await run('Tell me about Harbor.')
  assert.deepEqual(calls.at(-1)?.memories, [duplicate.turn.prompt])
  await run('By launch I mean a public release.')
  assert.equal(store.read('memory', note.id)?.text, 'By launch I mean a public release.')
  await dispatch({ type: 'thread.delete', id: newest.thread.id })
  assert.ok(store.read('memory', note.id))
  await dispatch({ type: 'thread.delete', id: duplicate.thread.id })
  assert.equal(
    store.list('memory').some((m) => /harbor/i.test(m.text)),
    false,
  )
  assert.deepEqual(agent.memoryHistory().candidates, [])
})

test('an interrupted or paused turn is never eligible even after learning resumes', async (t) => {
  const gate = Promise.withResolvers<string>()
  const { agent, store, dispatch, run, calls } = workspace(t, async function* ({ threadId }) {
    if (threadId === 'slow') yield await gate.promise
    else if (threadId === 'proposal')
      yield '{"piteser":{"kind":"delegate","botId":"absent","title":"A task"}}'
    else yield 'Understood.'
  })
  const safe = archived(store, 'Harbor is our app.')
  const pending = run('I like brief responses.', 'slow')
  try {
    await dispatch({ type: 'memory.automatic', enabled: false })
    assert.throws(() => agent.memoryHistory(), { status: 409 })
    await run('I like detailed answers.')
    archived(store, 'Legacy is our app.')
    await dispatch({ type: 'memory.automatic', enabled: true })
  } finally {
    gate.resolve('Okay.')
  }
  assert.equal((await pending).memoryReviewable, false)
  await run('I like short replies.', 'proposal')
  await run('I like short answers.', 'slack', 'slack')
  await agent.run(
    { ...model, threadId: 'blocked', runId: 'blocked', prompt: 'I like short answers.' },
    'web',
    ignore,
    undefined,
    undefined,
    false,
  )
  const current = await run('I like concise answers.')
  assert.equal(calls.at(-1)?.learning, undefined)
  assert.equal(current.learnedMemoryIds, undefined)
  const preview = agent.memoryHistory()
  assert.deepEqual(
    preview.candidates.map((item) => item.text),
    [safe.turn.prompt, current.prompt],
  )
  await dispatch(selection(preview))
  await run('What is the weather?')
  assert.deepEqual(calls.at(-1)?.memories, [current.prompt])
})

test('history refuses stale, duplicate, invented and non-web selections without partial writes', async (t) => {
  const { agent, store, dispatch } = workspace(t)
  const first = archived(store, 'Harbor is our app.')
  archived(store, 'Delta is an exchange in Harbor.')
  const batch = selection(agent.memoryHistory())
  const [one] = batch.ids
  for (const ids of [
    [one!, 'invented'],
    [one!, one!],
  ])
    await assert.rejects(dispatch({ ...batch, ids }), { status: 409 })
  await assert.rejects(dispatch({ ...batch, type: 'memory.skip' }), { status: 409 })
  for (const channel of ['slack', 'telegram'] as const)
    await assert.rejects(agent.dispatch('other-' + channel, batch, channel), { status: 403 })
  assert.equal(store.revision, batch.revision)
  await dispatch({ type: 'thread.delete', id: first.thread.id })
  await assert.rejects(dispatch(batch), { status: 409 })
  assert.equal(store.read('memoryReview', 'history'), undefined)
  assert.deepEqual(store.list('memory'), [])
  await dispatch({ type: 'memory.automatic', enabled: false })
  await assert.rejects(dispatch({ ...batch, revision: store.revision }), { status: 409 })
})

test('history commits the batch and receipt atomically and cannot resurrect edits or skipped facts', async (t) => {
  const { agent, store, dispatch } = workspace(t)
  archived(store, 'Orion is our app.')
  const edit = archived(store, 'Cove is our service.')
  archived(store, 'Beacon is our tool.')
  const before = selection(agent.memoryHistory())
  const batch = { ...before, ids: before.ids.slice(0, 2) }
  store.db.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON entities
    WHEN new.kind='memory' AND EXISTS (SELECT 1 FROM entities WHERE kind='memory')
    BEGIN SELECT RAISE(ABORT,'synthetic failure'); END`)
  await assert.rejects(agent.dispatch('review', batch, 'web'), /synthetic failure/)
  assert.equal(store.revision, batch.revision)
  assert.deepEqual(store.list('memory'), [])
  assert.deepEqual(selection(agent.memoryHistory()), before)
  store.db.exec('DROP TRIGGER fail_second')
  await agent.dispatch('review', batch, 'web')
  await assert.rejects(agent.dispatch('review', batch, 'web'), { status: 409 })
  const [edited, forgotten] = store.list('memory')
  await dispatch({ type: 'memory.update', id: edited!.id, expected: edited!.text, text: 'Edited.' })
  await dispatch({ type: 'memory.forget', id: forgotten!.id })
  await dispatch({ type: 'thread.delete', id: edit.thread.id })
  assert.equal(store.list('memory')[0]?.text, 'Edited.')
  assert.deepEqual(agent.memoryHistory().candidates, [])
  assert.doesNotMatch(
    JSON.stringify(store.db.prepare('SELECT * FROM events').all()),
    /Orion|Cove|Beacon|Edited/,
  )
})

test('a later review can pick up slower replies without reoffering a removed preference', async (t) => {
  const gate = Promise.withResolvers<string>()
  const { agent, run, dispatch, store } = workspace(t, async function* ({ threadId }) {
    yield threadId === 'slow' || threadId === 'repeat' ? await gate.promise : 'Okay.'
  })
  const pending = run('I like short answers.', 'slow')
  const language = 'My preferred language is Thai.'
  const repeat = run(language, 'repeat')
  try {
    await run(language, 'first')
    await dispatch(selection(agent.memoryHistory()))
  } finally {
    gate.resolve('Okay.')
  }
  assert.equal((await pending).memoryReviewable, true)
  assert.equal((await repeat).memoryReviewable, false)
  assert.equal((await run(language)).memoryReviewable, false)
  await dispatch({ type: 'memory.forget', id: store.list('memory')[0]!.id })
  assert.deepEqual(
    agent.memoryHistory().candidates.map((item) => item.text),
    ['I like short answers.'],
  )
})

test('review selects one current response style and one language and respects owner edits', async (t) => {
  const { agent, calls, store, run, dispatch } = workspace(t)
  await run('My preferred language is Thai.')
  await run('I like short answers.')
  await run('My preferred language is English.')
  await run('ชอบคำตอบละเอียด')
  const preview = agent.memoryHistory()
  const latest = ['My preferred language is English.', 'ชอบคำตอบละเอียด']
  assert.deepEqual(
    preview.candidates.map((item) => item.text),
    latest,
  )
  await dispatch(selection(preview))
  await run('Hello')
  assert.deepEqual(calls.at(-1)?.memories, latest.toReversed())
  const style = store.list('memory')[0]!
  await dispatch({
    type: 'memory.update',
    id: style.id,
    expected: style.text,
    text: 'I prefer concise replies.',
  })
  await run('I like detailed answers.')
  await run('I prefer detailed replies.')
  await run('Hello')
  assert.deepEqual(calls.at(-1)?.memories, ['I prefer concise replies.', latest[0]])
  assert.deepEqual(agent.memoryHistory().candidates, [])
})

test('an earlier copy of a forgotten note stays out of review while unrelated history remains', async (t) => {
  const { store, agent, run, dispatch } = workspace(t)
  archived(store, 'Harbor is our app.')
  archived(store, 'Cove is our website.')
  archived(store, 'Launch means a preview.')
  const repeated = await run('HARBOR is our app')
  const corrected = await run('By launch I mean our public announcement.')
  await dispatch({ type: 'memory.forget', id: repeated.learnedMemoryIds![0]! })
  await dispatch({
    type: 'memory.update',
    id: corrected.learnedMemoryIds![0]!,
    expected: corrected.prompt,
    text: 'New terminology.',
  })
  assert.deepEqual(
    agent.memoryHistory().candidates.map((item) => item.text),
    ['Cove is our website.'],
  )
  await dispatch({ type: 'memory.save', text: 'Cove is our website.' })
  await dispatch({ type: 'memory.forget', id: store.list('memory')[0]!.id })
  archived(store, 'Pier is our project.')
  assert.deepEqual(
    agent.memoryHistory().candidates.map((item) => item.text),
    ['Pier is our project.'],
  )
})

test('conflicting preferences need paired review, survive restart and reject stale decisions', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'piteser-memory-review-'))
  try {
    const first = workspace(t, undefined, dir)
    const initial = 'I prefer concise replies.'
    const note = await first.run(initial, 'learned')
    const id = note.learnedMemoryIds![0]!
    await first.run('I like short answers.')
    await first.run('I prefer detailed replies, no memory.')
    assert.deepEqual(first.agent.snapshot().memoryConflicts, [])
    const newer = await first.run('I prefer detailed replies.', 'first-review')
    assert.equal(newer.learnedMemoryIds, undefined)
    assert.equal(first.store.read('memory', id)?.text, initial)
    const review = first.agent.snapshot().memoryConflicts![0]!
    assert.equal(review.id, id)
    assert.equal(review.proposed, newer.prompt)
    assert.doesNotMatch(JSON.stringify(first.store.list('memoryConflict')), /detailed/)
    await first.agent.close()
    const { agent, store, dispatch, run, calls } = workspace(t, undefined, dir)
    assert.deepEqual(agent.snapshot().memoryConflicts, [review])
    const accept = {
      type: 'memory.resolve',
      id,
      revision: review.revision,
      choice: 'replace',
    } as const
    await assert.rejects(dispatch(accept), { status: 403 })
    await assert.rejects(agent.dispatch('channel', accept, 'slack', 'phone'), { status: 403 })
    await run('How are things?')
    assert.deepEqual(calls.at(-1)?.memories, [initial])
    await run('I like detailed answers.', 'second-review')
    const current = agent.snapshot().memoryConflicts!
    assert.equal(current.length, 1)
    assert.ok(current[0]!.revision > review.revision)
    await assert.rejects(agent.dispatch('stale', accept, 'web', 'phone'), { status: 409 })
    const latest = { ...accept, revision: current[0]!.revision }
    await agent.dispatch('replace', latest, 'web', 'phone')
    await assert.rejects(agent.dispatch('again', latest, 'web', 'tablet'), { status: 409 })
    assert.deepEqual(agent.snapshot().memoryConflicts, [])
    assert.equal(store.read('memory', id)?.learned, undefined)
    await dispatch({ type: 'thread.delete', id: 'learned' })
    await dispatch({ type: 'thread.delete', id: 'second-review' })
    await run('How are things?')
    assert.deepEqual(calls.at(-1)?.memories, ['I like detailed answers.'])
    assert.deepEqual(agent.memoryHistory().candidates, [])
    assert.doesNotMatch(
      JSON.stringify(store.db.prepare('SELECT * FROM events').all()),
      /detailed|concise/,
    )
    await agent.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('manual definitions stay put and skipped, deleted or forgotten statements cannot be restored', async (t) => {
  const { agent, store, run, dispatch } = workspace(t)
  await dispatch({ type: 'memory.save', text: 'Launch means a preview.' })
  const initial = store.list('memory')[0]!
  const id = initial.id
  await run('By launch I mean the preview.')
  await run('Launch means a secret key.')
  assert.deepEqual(agent.snapshot().memoryConflicts, [])
  const correction = 'By launch I mean a rollout.'
  await run(correction, 'first', 'telegram')
  const review = agent.snapshot().memoryConflicts![0]!
  assert.equal(review.source, 'telegram')
  assert.equal(review.proposed, correction)
  assert.deepEqual(store.read('memory', id), initial)
  await agent.dispatch(
    'keep',
    { type: 'memory.resolve', id, revision: review.revision, choice: 'keep' },
    'web',
    'paired',
  )
  assert.deepEqual(agent.snapshot().memoryConflicts, [])
  assert.deepEqual(store.read('memory', id), initial)
  await run('Launch means a rollout.', 'change')
  const decide = {
    type: 'memory.resolve',
    id,
    revision: agent.snapshot().memoryConflicts![0]!.revision,
    choice: 'replace',
  } as const
  await dispatch({ type: 'thread.delete', id: 'change' })
  assert.deepEqual(store.list('memoryConflict'), [])
  await assert.rejects(agent.dispatch('removed', decide, 'web', 'device'), { status: 409 })
  await run(correction)
  const revision = agent.snapshot().memoryConflicts![0]!.revision
  await dispatch({
    type: 'memory.update',
    id,
    expected: initial.text,
    text: 'Launch means a release.',
  })
  assert.deepEqual(store.list('memoryConflict'), [])
  await assert.rejects(agent.dispatch('edited', { ...decide, revision }, 'web', 'device'), {
    status: 409,
  })
  await run(correction)
  assert.equal(agent.snapshot().memoryConflicts!.length, 1)
  await dispatch({ type: 'memory.forget', id })
  assert.deepEqual(store.list('memoryConflict'), [])
  assert.deepEqual(agent.memoryHistory().candidates, [])
})

test('paused, scoped and superseded replies cannot queue new memory changes', async (t) => {
  const gate = Promise.withResolvers<string>()
  const { agent, run, dispatch } = workspace(t, async function* ({ threadId }) {
    yield threadId === 'slow' ? await gate.promise : 'Okay.'
  })
  await run('Launch means a preview.')
  const slow = run('Launch means a release.', 'slow')
  try {
    await run('Launch means a rollout.')
  } finally {
    gate.resolve('Done')
  }
  await slow
  const conflicts = agent.snapshot().memoryConflicts!
  assert.equal(conflicts[0]!.proposed, 'Launch means a rollout.')
  await dispatch({ type: 'memory.automatic', enabled: false })
  await run('Launch means a launch event.')
  await dispatch({ type: 'memory.automatic', enabled: true })
  await agent.run(
    {
      ...model,
      threadId: 'scoped',
      runId: 'project',
      prompt: 'Launch means a project.',
      project: 'fillx',
      projectVersion: 'initial',
    },
    'web',
    ignore,
    undefined,
    'phone',
  )
  assert.deepEqual(agent.snapshot().memoryConflicts, conflicts)
  assert.deepEqual(agent.memoryHistory().candidates, [])
})
