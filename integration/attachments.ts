import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Agent, Store } from '@piteser/agent'
import { attachmentTypes, type ChatContext, type Command } from '@piteser/core'

const local = { provider: 'cod', model: 'local' } as const
const room = 'topic'
const owner = 'paired-browser'
const note = {
  name: 'notes.md',
  type: 'text/markdown',
  bytes: Buffer.from('private project notes'),
} as const
const input = { ...local, prompt: '', threadId: room, runId: 'first' }
const ignore = () => {}
function fixture(t: TestContext, directory = ':memory:') {
  const calls: ChatContext[] = []
  const store = new Store(directory)
  const agent = new Agent(
    store,
    {
      providers: () => [
        {
          id: 'cod',
          label: 'Local',
          models: ['local', 'unsupported'],
          defaultModel: 'local',
          available: true,
          attachmentTypes: { local: [...attachmentTypes] },
        },
      ],
      async *generate(context) {
        calls.push(context)
        yield 'Received.'
      },
    },
    { connections: [], lookup: async () => assert.fail('Unexpected action') },
  )
  const dispatch = (cmd: Command) => agent.dispatch(randomUUID(), cmd, 'web', owner)
  t.after(async () => {
    if (store.db.isOpen) await agent.close()
  })
  return { calls, agent, store, files: agent.files, dispatch }
}

test('uploads expire and are private to the staging PWA session', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { files, agent, calls } = fixture(t)
  const f = files.upload(note, 'web', owner)
  assert.throws(() => files.upload(note, 'telegram', owner), { status: 403 })
  assert.throws(() => files.read(f.id, 'other'), { status: 404 })
  assert.throws(() => files.remove(f.id, 'other'), { status: 404 })
  assert.throws(() => files.prepare([f.id]), { status: 403 })
  const task = { ...input, attachmentIds: [f.id] }
  await assert.rejects(agent.run(task, 'slack', ignore, undefined, owner), { status: 403 })
  t.mock.timers.tick(3600001)
  assert.throws(() => files.read(f.id, owner), { status: 404 })
  assert.throws(() => files.prepare([f.id], owner), { status: 404 })
  assert.equal(calls.length, 0)
  const active = files.upload(note, 'web', owner)
  const other = files.upload(note, 'web', 'other')
  files.forget(owner)
  assert.throws(() => files.read(active.id, owner), { status: 404 })
  assert.deepEqual(files.read(other.id, 'other').attachment, other)
  files.remove(other.id, 'other')
  assert.throws(() => files.read(other.id, 'other'), { status: 404 })
})

test('chat commits file metadata atomically, sends bytes once and clears them on deletion', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'piteser-files-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { agent, store, calls, files } = fixture(t, dir)
  const f = files.upload(note, 'web', owner)
  const task = { ...input, attachmentIds: [f.id] }
  await assert.rejects(agent.run(task, 'web', ignore, undefined, 'other'), { status: 404 })
  await assert.rejects(
    agent.run({ ...task, model: 'unsupported' }, 'web', ignore, undefined, owner),
    { status: 422 },
  )
  assert.equal(store.revision, 0)
  store.db.exec(
    "CREATE TRIGGER failure BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'test rollback'); END;",
  )
  await assert.rejects(agent.run(task, 'web', ignore, undefined, owner), /test rollback/)
  assert.throws(() => files.read(f.id, 'other'), { status: 404 })
  assert.equal(store.read('thread', room), undefined)
  store.db.exec('DROP TRIGGER failure')
  const turn = await agent.run(task, 'web', ignore, undefined, owner)
  assert.deepEqual(turn.attachments, [f])
  assert.equal(store.read('thread', room)?.title, note.name)
  assert.deepEqual(Buffer.from(calls[0]!.attachments![0]!.bytes), note.bytes)
  assert.throws(() => files.remove(f.id, owner), { status: 404 })
  await assert.rejects(agent.run({ ...task, runId: 'repeat' }, 'web', ignore, undefined, owner), {
    status: 404,
  })
  await agent.run({ ...input, runId: 'next', prompt: 'What now?' }, 'web', ignore)
  assert.equal(calls[1]?.attachments, undefined)
  assert.doesNotMatch(JSON.stringify(calls[1]), /notes.md|private project notes/)
  assert.doesNotMatch(
    JSON.stringify(store.db.prepare('SELECT * FROM events').all()),
    /notes.md|private project notes|paired-browser/,
  )
  assert.doesNotMatch(
    JSON.stringify(store.read('thread', room)),
    /private project notes|paired-browser/,
  )
  await agent.close()
  const restored = fixture(t, dir)
  assert.deepEqual(restored.store.read('thread', room)?.turns[0]?.attachments, [f])
  assert.deepEqual(Buffer.from(restored.files.read(f.id, 'other').bytes), note.bytes)
  await restored.dispatch({ type: 'thread.delete', id: room })
  assert.throws(() => restored.files.read(f.id, owner), { status: 404 })
})

test(
  'a discussion shares only the selected post or comment files with compatible invitees',
  { timeout: 5000 },
  async (t) => {
    const { store, calls, files, dispatch } = fixture(t)
    const root = files.upload(note, 'web', owner)
    const child = files.upload({ ...note, name: 'other.txt', type: 'text/plain' }, 'web', owner)
    await dispatch({
      type: 'discussion.create',
      id: room,
      title: 'Review',
      body: '',
      attachmentIds: [root.id],
    })
    await dispatch({ type: 'discussion.comment', id: room, body: '', attachmentIds: [child.id] })
    const post = store.read('discussion', room)!
    const comment = post.comments[0]!
    assert.deepEqual(post.attachments, [root])
    assert.deepEqual(comment.attachments, [child])
    assert.equal('attachments' in store.discussions()[0]!, false)
    const participant = { ...local, name: 'Ada', role: 'Review' }
    const start = {
      type: 'discussion.start',
      id: room,
      participants: [participant, { ...participant, name: 'Bo' }],
    } as const
    await assert.rejects(
      dispatch({
        ...start,
        participants: [participant, { ...participant, name: 'Bo', model: 'unsupported' }],
      }),
      { status: 422 },
    )
    assert.equal(calls.length, 0)
    for (const [target, expected] of [
      [{}, root],
      [{ parentId: comment.id }, child],
    ] as const) {
      const done = Promise.withResolvers<void>()
      const unsubscribe = store.subscribe((event) => {
        if (event.type === 'discussion.completed') done.resolve()
      })
      await dispatch({ ...start, ...target, participants: [...start.participants] })
      await done.promise
      unsubscribe()
      assert.equal(calls.length, 2)
      for (const call of calls.splice(0))
        assert.deepEqual(
          call.attachments?.map((item) => item.attachment),
          [expected],
        )
    }
    await dispatch({ type: 'discussion.delete', id: room })
    for (const file of [root, child])
      assert.throws(() => files.read(file.id, owner), { status: 404 })
  },
)

test('many tiny uploads count against both temporary and durable storage quotas', (t) => {
  const { files, store } = fixture(t)
  for (let i = 0; i < 128; i++) files.upload(note, 'web', owner)
  assert.throws(() => files.upload(note, 'web', owner), { status: 413 })
  files.forget(owner)
  store.db.exec(`
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
    INSERT INTO files(id,name,type,size,bytes,kind,entity)
    SELECT 'item-'||i,'a.txt','text/plain',1,x'61','thread','past' FROM n
  `)
  assert.throws(() => files.upload(note, 'web', owner), { status: 413 })
  store.commit('cleanup', { type: 'thread.deleted', id: 'past' })
  assert.equal(files.upload(note, 'web', owner).name, note.name)
})
