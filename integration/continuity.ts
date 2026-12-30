import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Agent, Store } from '@piteser/agent'

function create(directory = ':memory:') {
  return new Agent(
    new Store(directory),
    {
      providers: () => [
        { id: 'cod', label: 'Codex', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate({ prompt }) {
        if (prompt === 'fail') throw new Error('offline')
        yield 'Result with needle.'
      },
    },
    { connections: [], lookup: async () => assert.fail('No external lookups') },
  )
}
const model = { provider: 'cod', model: 'test' } as const

test('history pages preserve both sides and exact positions without including interrupted turns or mixed channel receipts', async (t) => {
  const agent = create()
  t.after(() => agent.close())
  for (let i = 0; i < 12; i++) {
    await agent.run(
      { ...model, threadId: 'same', runId: 'run' + i, prompt: 'needle ' + i },
      'web',
      () => {},
    )
  }
  const page = agent.searchHistory({ query: 'Needle' })
  assert.equal(page.hits.length, 20)
  assert.ok(page.next)
  await agent.dispatch('pin', { type: 'thread.pin', id: 'same', pinned: true }, 'web')
  const rest = agent.searchHistory({ query: 'Needle', after: page.next })
  assert.equal(rest.hits.length, 4)
  assert.equal(rest.next, undefined)
  assert.equal(
    new Set([...page.hits, ...rest.hits].map((hit) => hit.turnId + ':' + hit.side)).size,
    24,
  )
  await agent.run(
    { ...model, threadId: 'same', runId: 'channel', prompt: 'legacy needle' },
    'slack',
    () => {},
  )
  assert.deepEqual(agent.searchHistory({ query: 'legacy' }).hits, [])
  const before = agent.snapshot().unread
  await agent.run(
    { ...model, threadId: 'same', runId: 'run0', prompt: 'ambiguous origin' },
    'telegram',
    () => {},
  )
  assert.deepEqual(agent.snapshot().unread, before)
  assert.deepEqual(agent.searchHistory({ query: 'ambiguous origin' }).hits, [])
  await assert.rejects(
    agent.run({ ...model, threadId: 'same', runId: 'failed', prompt: 'fail' }, 'web', () => {}),
  )
  assert.deepEqual(agent.searchHistory({ query: 'fail' }).hits, [])
  assert.equal(agent.snapshot().unread![0]?.failed, true)
  await agent.dispatch('delete', { type: 'thread.delete', id: 'same' }, 'web')
  assert.deepEqual(agent.snapshot().unread, [])
})

test(
  'board results target the final agent comment across restarts and remain separate from chat ids',
  { timeout: 5000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'piteser-results-'))
    let agent = create(directory)
    t.after(async () => {
      if (agent.store.db.isOpen) await agent.close()
      await rm(directory, { recursive: true, force: true })
    })
    const id = 'same'
    await agent.run({ ...model, threadId: id, runId: 'chat', prompt: 'Hello' }, 'web', () => {})
    await agent.dispatch(
      'create',
      { type: 'discussion.create', id, title: 'Private', body: 'Plan' },
      'web',
    )
    const done = Promise.withResolvers<void>()
    const detach = agent.store.subscribe(({ type }) => {
      if (type === 'discussion.completed') done.resolve()
    })
    await agent.dispatch(
      'start',
      { type: 'discussion.start', id, participants: [{ ...model, name: 'Ada', role: 'Review' }] },
      'web',
    )
    await done.promise
    detach()
    const result = agent.snapshot().unread!
    assert.equal(result.length, 2)
    assert.equal(result[0]?.kind, 'discussion')
    assert.equal(result[0]?.entryId, agent.store.read('discussion', id)?.comments.at(-1)?.id)
    await agent.dispatch(
      'comment',
      { type: 'discussion.comment', id, body: 'An owner note' },
      'web',
    )
    await agent.close()
    agent = create(directory)
    assert.deepEqual(agent.snapshot().unread, result)
    await agent.dispatch('delete', { type: 'discussion.delete', id }, 'web')
    assert.deepEqual(agent.snapshot().unread, result.slice(1))
  },
)
