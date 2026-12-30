import assert from 'node:assert/strict'
import { test } from 'node:test'
import { retryFailed } from '../apps/bot/src/tools/retry.ts'

const target = { repo: 'org/repo', runId: 123, attempt: 2 }
const snapshot = {
  repository: { full_name: 'Org/Repo' },
  id: target.runId,
  run_attempt: target.attempt,
  status: 'completed',
  conclusion: 'failure',
}
const signal = new AbortController().signal

test('approved retries check the exact GitHub attempt then request only failed jobs', async () => {
  const calls: (readonly string[])[] = []
  await retryFailed(target, signal, async (program, args, received) => {
    assert.equal(program, 'gh')
    assert.equal(received, signal)
    calls.push(args)
    return calls.length === 1 ? snapshot : null
  })
  assert.deepEqual(calls, [
    ['api', 'repos/org/repo/actions/runs/123', '--hostname', 'github.com', '--method', 'GET'],
    [
      'api',
      'repos/org/repo/actions/runs/123/rerun-failed-jobs',
      '--hostname',
      'github.com',
      '--method',
      'POST',
    ],
  ])
})

test('invalid targets, changed runs and cancellation never send the retry', async () => {
  let calls = 0
  for (const input of [
    { runId: 0 },
    { attempt: 1.1 },
    { repo: 'org/..' },
    { repo: 'org/repo?other' },
  ]) {
    await assert.rejects(
      retryFailed({ ...target, ...input }, signal, async () => {
        calls++
      }),
    )
  }
  assert.equal(calls, 0)
  for (const changed of [
    { repository: { full_name: 'somewhere/else' } },
    { id: 124 },
    { run_attempt: 3 },
    { conclusion: 'success' },
    { status: 'queued' },
    { conclusion: null },
  ]) {
    const methods: string[] = []
    await assert.rejects(
      retryFailed(target, signal, async (_, args) => {
        methods.push(args.at(-1)!)
        return { ...snapshot, ...changed }
      }),
      /no longer matches/,
    )
    assert.deepEqual(methods, ['GET'])
  }
  const aborted = new AbortController()
  await assert.rejects(
    retryFailed(target, aborted.signal, async () => {
      calls++
      aborted.abort()
      return snapshot
    }),
    { name: 'AbortError' },
  )
  assert.equal(calls, 1)
})

test('an ambiguous POST result is never automatically retried', async () => {
  let writes = 0
  await assert.rejects(
    retryFailed(target, signal, async (_, args) => {
      if (args.at(-1) === 'GET') return snapshot
      writes++
      throw new Error('Disconnected')
    }),
    /Disconnected/,
  )
  assert.equal(writes, 1)
})
