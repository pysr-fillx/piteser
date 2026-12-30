import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createAuthorizer } from '@piteser/core/authorization'
import { RetryApprovals, retryDefinition, type RetryTarget } from '../apps/bot/src/approvals.ts'
import { channelRun, privateRun, readerPolicy } from '../simulation/tool-fixture.ts'

const resource = readerPolicy.bindings[0]!.resource
const target = { repo: resource.id, runId: 100, attempt: 1 }
const signal = new AbortController().signal
const authorize = createAuthorizer({
  ...readerPolicy,
  roles: [{ id: 'ci-reader', permissions: ['github.runs.retry'] }],
})
const options = {
  resource,
  context: privateRun,
  authorize,
  execute: async () => assert.fail('Unexpected dispatch'),
}
async function temporary(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-retries-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

test('only the private operator can submit an exact, authorized GitHub attempt', async (t) => {
  const directory = await temporary(t)
  assert.equal(retryDefinition(resource).effect, 'write')
  for (const context of [channelRun, { ...privateRun, actorId: 'monitor' }])
    assert.throws(() => new RetryApprovals(directory, { ...options, context }), { code: 'denied' })
  let revoked = true
  const approvals = new RetryApprovals(directory, {
    ...options,
    authorize: (actor, tool) =>
      revoked ? { allowed: false, reason: 'revoked' } : authorize(actor, tool),
  })
  try {
    assert.throws(() => approvals.propose(target), { code: 'denied' })
    revoked = false
    for (const change of [
      { runId: 1.5 },
      { runId: '123' },
      { attempt: 0 },
      { runId: Number.MAX_SAFE_INTEGER + 1 },
      { repo: 'org/..' },
      { actorId: 'owner' },
      { status: 'submitted' },
    ])
      assert.throws(() => approvals.propose({ ...target, ...change }), { code: 'invalid' })
    assert.throws(() => approvals.propose({ ...target, repo: 'org/other' }), { code: 'denied' })
    assert.deepEqual(approvals.recent(), [])
    const { id } = approvals.propose(target)
    revoked = true
    assert.equal((await approvals.decide(id, 'approve', signal)).status, 'denied')
    revoked = false
    await assert.rejects(approvals.decide(id, 'approve', signal), { code: 'conflict' })
    assert.equal(approvals.propose(target).status, 'denied')
  } finally {
    approvals.close()
  }
})

test('two operators racing on the same attempt cannot dispatch it twice', async (t) => {
  const directory = await temporary(t)
  const done = Promise.withResolvers<void>()
  const calls: RetryTarget[] = []
  const config = {
    ...options,
    execute: async (attempt: RetryTarget) => {
      calls.push(attempt)
      await done.promise
    },
  }
  const first = new RetryApprovals(directory, config)
  const second = new RetryApprovals(directory, config)
  const other = new RetryApprovals(directory, {
    ...config,
    authorize: () => ({ allowed: true, reason: 'Separate installation, same repository' }),
    resource: { ...resource, connection: { ...resource.connection, id: 'other' } },
  })
  try {
    const pending = first.propose(target)
    assert.equal(pending.status, 'pending')
    assert.deepEqual(second.propose(target), pending)
    assert.deepEqual(other.recent(), [])
    await assert.rejects(other.decide(pending.id, 'reject', signal), { code: 'missing' })
    assert.throws(() => other.propose(target), { code: 'conflict' })
    const dispatch = first.decide(pending.id, 'approve', signal)
    assert.equal(second.propose(target).status, 'executing')
    await assert.rejects(second.decide(pending.id, 'approve', signal), { code: 'conflict' })
    done.resolve()
    assert.equal((await dispatch).status, 'submitted')
    assert.deepEqual(calls, [target])
  } finally {
    first.close()
    second.close()
    other.close()
  }
  const reopened = new RetryApprovals(directory, config)
  try {
    const original = reopened.propose(target)
    assert.equal(original.status, 'submitted')
    await assert.rejects(reopened.decide(original.id, 'approve', signal), { code: 'conflict' })
    const next = reopened.propose({ ...target, attempt: 2 })
    assert.notEqual(next.id, original.id)
    assert.equal(next.status, 'pending')
    assert.deepEqual(calls, [target])
  } finally {
    reopened.close()
  }
})

test('expiry, rejection and ambiguous failure are terminal and do not record diagnostics', async (t) => {
  const directory = await temporary(t)
  let now = 100
  let calls = 0
  const approvals = new RetryApprovals(directory, {
    ...options,
    now: () => now,
    execute: async () => {
      calls++
      throw new Error('sensitive provider failure')
    },
  })
  try {
    const pending = approvals.propose(target)
    now = pending.expiresAt
    await assert.rejects(approvals.decide(pending.id, 'approve', signal), { code: 'conflict' })
    assert.equal(approvals.propose(target).status, 'expired')
    const rejected = approvals.propose({ ...target, runId: 101 })
    assert.equal((await approvals.decide(rejected.id, 'reject', signal)).status, 'rejected')
    await assert.rejects(approvals.decide(rejected.id, 'approve', signal), { code: 'conflict' })
    const failed = approvals.propose({ ...target, runId: 102 })
    assert.equal((await approvals.decide(failed.id, 'approve', signal)).status, 'failed')
    await assert.rejects(approvals.decide(failed.id, 'approve', signal), { code: 'conflict' })
    assert.equal(calls, 1)
    assert.deepEqual(
      approvals.recent().map((item) => item.status),
      ['failed', 'rejected', 'expired'],
    )
  } finally {
    approvals.close()
  }
  const file = join(directory, 'approvals.sqlite')
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.equal((await readFile(file)).includes('sensitive provider failure'), false)
})
