import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { defineTool } from '@piteser/core/tools'
import { createAuthorizer } from '../../packages/core/src/authorization.ts'
import { ToolAudit } from '../../packages/core/server/audit.ts'
import { createExecutor } from '../../packages/core/server/executor.ts'
import { scenario } from '../harness.ts'
import { channelRun, privateRun, readerPolicy, sampleStatus } from '../tool-fixture.ts'

export default scenario('executor', async (sim) => {
  const observed: number[] = []
  const status = sampleStatus((run) => observed.push(run))
  const call = { name: status.definition.name, input: { run: 42 } }
  const secret = 'private test payload'
  let prepared = 0
  const controlled = defineTool(
    { ...status.definition, name: 'controlled' },
    (input) => {
      prepared++
      return input
    },
    async (input) => {
      if (input === 'fault') throw new Error(secret)
      if (input === 'hang') return new Promise<never>(() => {})
      if (input === 'large') return 'x'.repeat(128 * 1024)
      return input
    },
  )
  const write = {
    ...controlled,
    definition: { ...controlled.definition, name: 'retry', effect: 'write' as const },
  }
  const audit = new ToolAudit(sim.directory)
  const authorize = createAuthorizer(readerPolicy)
  const signal = new AbortController().signal
  let revoked = false
  try {
    assert.throws(() => createExecutor([status, status], authorize, audit), /unique/)
    const executor = createExecutor(
      [status, controlled, write],
      (context, tool) =>
        revoked ? { allowed: false, reason: 'Revoked' } : authorize(context, tool),
      audit,
    )
    const shared = executor.forRun(channelRun)
    assert.deepEqual(shared.tools, [])
    const denied = { ok: false, error: 'denied' }
    assert.deepEqual(await shared.invoke({ name: 'controlled', input: secret }, signal), denied)
    const session = executor.forRun(privateRun)
    const { invoke } = session
    assert.deepEqual(
      session.tools.map((t) => t.name),
      [call.name, 'controlled', 'retry'],
    )
    assert.deepEqual(await invoke({ name: secret, input: {} }, signal), denied)
    assert.deepEqual(await invoke({ name: 'retry', input: {} }, signal), {
      ok: false,
      error: 'approval-required',
    })
    assert.equal(prepared, 0)
    assert.deepEqual(await invoke({ ...call, input: { run: 42, repo: secret } }, signal), {
      ok: false,
      error: 'invalid',
    })
    assert.deepEqual(await invoke(call, signal), { ok: true, value: { run: 42, status: 'failed' } })
    assert.deepEqual(await invoke(call, AbortSignal.abort()), { ok: false, error: 'cancelled' })
    revoked = true
    assert.deepEqual(await invoke(call, signal), denied)
    revoked = false
    assert.deepEqual(observed, [42])
    sim.step('audited decisions', audit.recent())

    const request = (input: string, parent = signal) =>
      invoke({ name: 'controlled', input }, parent)
    assert.deepEqual(await request(secret), { ok: true, value: secret })
    assert.deepEqual(await request('x'.repeat(32 * 1024)), { ok: false, error: 'invalid' })
    for (const input of ['fault', 'large'])
      assert.deepEqual(await request(input), { ok: false, error: 'failed' })
    const controller = new AbortController()
    const cancelled = request('hang', controller.signal)
    await sim.advance(1)
    controller.abort()
    assert.deepEqual(await cancelled, { ok: false, error: 'cancelled' })
    const timedOut = request('hang')
    await sim.advance(15_000)
    assert.deepEqual(await timedOut, { ok: false, error: 'failed' })
    assert.throws(() => audit.recent(-1), RangeError)
  } finally {
    audit.close()
  }
  const file = join(sim.directory, 'tool-audit.sqlite')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(readFileSync(file).includes(secret), false)
  const reopened = new ToolAudit(sim.directory)
  try {
    const records = reopened.recent()
    assert.deepEqual(reopened.recent(1), records.slice(0, 1))
    assert.deepEqual(records.map((entry) => entry.outcome).reverse(), [
      'denied',
      'denied',
      'approval-required',
      'invalid',
      'allowed',
      'cancelled',
      'denied',
      'allowed',
      'invalid',
      'failed',
      'failed',
      'cancelled',
      'failed',
    ])
    sim.step('redacted receipts after restart', records)
  } finally {
    reopened.close()
  }
  const unavailable = createExecutor([controlled], authorize, audit).forRun(privateRun)
  assert.deepEqual(await unavailable.invoke({ name: 'controlled', input: secret }, signal), {
    ok: false,
    error: 'failed',
  })
})
