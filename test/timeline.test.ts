import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Agent, Store } from '@piteser/agent'
import type { Ask } from '@piteser/core'
import { withTimeline } from '../packages/agent/src/timeline.ts'

function fixture(t: TestContext) {
  const store = new Store(':memory:')
  const agent = new Agent(
    store,
    {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['local'], defaultModel: 'local' },
      ],
      async *generate(input, _signal, usage) {
        if (input.prompt.includes('failure')) throw new Error('private failure')
        if (!input.history.length) usage?.({ input: 17, output: 3, total: 20 })
        yield 'private answer'
      },
    },
    { connections: [], lookup: () => assert.fail() },
  )
  t.after(() => agent.close())
  const run = (runId: string, prompt = 'private question', threadId = 'chat') => {
    const ask: Ask = { threadId, runId, provider: 'cod', model: 'local', prompt }
    return agent.run(ask, 'web', () => {})
  }
  return { agent, run }
}

test('execution spans keep exact usage and context counts, never prompts, replies or errors', async (t) => {
  const { agent, run } = fixture(t)
  await run('a')
  await run('b')
  await assert.rejects(run('c', 'private failure'), { status: 502 })
  const page = agent.timeline()
  assert.deepEqual(
    page.runs.map(({ status }) => status),
    ['failed', 'completed', 'completed'],
  )
  const [last, middle, first] = page.runs
  assert.equal(first!.calls[0]?.model, 'local')
  assert.equal(first!.calls[0]?.provider, 'cod')
  assert.deepEqual(first!.calls[0]?.usage, { input: 17, output: 3, total: 20 })
  assert.equal(middle!.calls[0]?.usage, undefined)
  assert.equal(middle!.calls[0]?.evidence.history, 1)
  assert.equal(last!.calls[0]?.status, 'failed')
  assert.ok(last!.finishedAt! >= last!.startedAt)
  assert.ok(last!.calls[0]!.finishedAt! >= last!.calls[0]!.startedAt)
  assert.doesNotMatch(JSON.stringify(page), /private/)
  await agent.dispatch('delete', { type: 'thread.delete', id: 'chat' }, 'web', 'paired')
  assert.deepEqual(agent.timeline(), { runs: [] })
})

test('timeline cursors do not repeat records after a concurrent run', async (t) => {
  const { agent, run } = fixture(t)
  for (let i = 0; i < 31; i++) await run('turn-' + i, 'private message', 'thread-' + i)
  const first = agent.timeline()
  assert.equal(first.runs.length, 30)
  assert.equal(first.runs.at(-1)?.revision, first.next)
  await run('new-run')
  const next = agent.timeline(first.next)
  assert.deepEqual(
    next.runs.map((item) => item.runId),
    ['turn-0'],
  )
  assert.equal(next.next, undefined)
})

test('restart preserves unfinished model evidence without inventing a completion time or rerunning it', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'piteser-spans-'))
  const store = new Store(directory)
  const selection = { provider: 'cod', model: 'local' } as const
  const startedAt = Date.now()
  const providers = () => [
    {
      id: 'cod' as const,
      label: 'Local',
      available: true,
      models: ['local'],
      defaultModel: 'local',
    },
  ]
  store.commit('web:previous', {
    type: 'run.started',
    thread: {
      source: 'web',
      id: 'room',
      title: 'Private title',
      running: true,
      updatedAt: startedAt,
      turns: [
        {
          ...selection,
          id: 'previous',
          status: 'running',
          createdAt: startedAt,
          prompt: 'Private question',
          reply: '',
        },
      ],
    },
  })
  const wrapped = withTimeline(
    {
      providers,
      async *generate() {
        yield 'Private partial'
      },
    },
    store.db,
  )
  const stream = wrapped
    .generate(
      {
        threadId: 'room',
        runId: 'previous',
        selection,
        prompt: 'Private question',
        history: [],
        tasks: [],
        memories: ['Private memory'],
      },
      new AbortController().signal,
    )
    [Symbol.asyncIterator]()
  await stream.next()
  store.close()
  await stream.return?.()
  const agent = new Agent(
    new Store(directory),
    { providers, generate: () => assert.fail() },
    { connections: [], lookup: () => assert.fail() },
  )
  t.after(async () => {
    await agent.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const [run] = agent.timeline().runs
  assert.equal(run?.status, 'failed')
  assert.equal(run?.calls[0]?.status, 'interrupted')
  assert.equal(run?.calls[0]?.evidence.memories, 1)
  assert.equal(run?.calls[0]?.finishedAt, undefined)
  assert.equal(run?.calls[0]?.usage, undefined)
  assert.doesNotMatch(JSON.stringify(run), /Private/)
})
