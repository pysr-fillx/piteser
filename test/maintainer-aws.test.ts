import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cupSession, verifyCup } from '../packages/agent/src/maintainer-aws.ts'

const target = {
  profile: 'test-profile',
  region: 'ap-southeast-1',
  accountId: '123456789012',
  role: 'CashMineReader',
}
const instance = 'i-12345678901234567'
const sts = JSON.stringify({
  Account: target.accountId,
  Arn: 'arn:aws:sts::123456789012:assumed-role/CashMineReader/test-user',
})
const ec2 = JSON.stringify([instance])
const signal = new AbortController().signal
const facts = {
  readOnly: true,
  approved: true,
  approvedAt: '2026-12-01T12:00:00.000Z',
  commissionSharePercent: '77.25',
  laterProposal: false,
  settlements: 3,
  matching: 3,
  creditRecorded: true,
  pendingCupWork: false,
  deliveredCupClaim: false,
}
const result = (fields: Record<string, unknown> = {}) =>
  'SessionId: sensitive\r\n> > PITESER_CUP=' +
  JSON.stringify({ ...facts, ...fields }) +
  '\r\nexit\n'

test('the fixed Cup check pins caller and host, then separates member credit from delivered claims', async () => {
  const calls: string[][] = []
  const verified = await verifyCup(
    target,
    instance,
    async (args) => {
      calls.push(args)
      return [sts, ec2, result()][calls.length - 1]!
    },
    signal,
  )
  assert.equal(verified.status, 'ok')
  assert.equal(verified.commissionSharePercent, '77.25')
  assert.equal(verified.creditRecorded, true)
  assert.equal(verified.deliveredCupClaim, false)
  assert.deepEqual(
    calls.map((c) => c.slice(0, 2)),
    [
      ['sts', 'get-caller-identity'],
      ['ec2', 'describe-instances'],
      ['ssm', 'start-session'],
    ],
  )
  assert.ok(calls.every((c) => c.includes(target.profile) && c.includes(target.region)))
  assert.deepEqual(calls[2]!.slice(2, 4), ['--target', instance])
  assert.doesNotMatch(
    JSON.stringify(verified),
    /sensitive|test-profile|test-user|123456789012|arn:|CashMineReader/,
  )
})

test('no host session for wrong role, account, wrong host or ambiguous host', async () => {
  for (const [identity, hosts] of [
    [sts.replace('Reader/', 'ReaderAdmin/'), ec2],
    [sts.replaceAll('123456789012', '000000000000'), ec2],
    [sts, '[]'],
    [sts, JSON.stringify([instance, instance])],
    [sts, JSON.stringify(['i-abcdef01234567890'])],
  ]) {
    let sessions = 0
    const verified = await verifyCup(
      target,
      instance,
      async ([service]) => {
        if (service === 'sts') return identity!
        if (service === 'ec2') return hosts!
        sessions++
        return result()
      },
      signal,
    )
    assert.equal(sessions, 0)
    assert.equal(verified.status, 'unavailable')
  }
})

test('untrusted output, CLI errors and conflicting settlement facts never establish a payout', async () => {
  async function probe(data: string | null) {
    return verifyCup(
      target,
      instance,
      async ([service]) => {
        if (service === 'sts') return sts
        if (service === 'ec2') return ec2
        if (data === null) throw Error('secret provider error')
        return data
      },
      signal,
    )
  }
  for (const output of [
    null,
    'garbage',
    result() + result(),
    result({ readOnly: false }),
    result({ secret: 'test-user' }),
    result({ commissionSharePercent: '101' }),
    result({ approvedAt: 'secret' }),
  ]) {
    const verified = await probe(output)
    assert.equal(verified.status, 'unavailable')
    assert.doesNotMatch(JSON.stringify(verified), /secret|test-user|commissionSharePercent/)
  }
  for (const invalid of [
    { approved: false },
    { matching: 2 },
    { settlements: 0, matching: 0 },
    { creditRecorded: false, deliveredCupClaim: true },
  ]) {
    const verified = await probe(result(invalid))
    assert.deepEqual(verified.status, 'inconsistent')
    assert.ok(!('approved' in verified))
  }
  const later = await probe(
    result({ laterProposal: true, pendingCupWork: true, deliveredCupClaim: true }),
  )
  assert.equal(later.status, 'ok')
  assert.equal(later.laterProposal, true)
  assert.equal(later.pendingCupWork, true)
  assert.equal(later.deliveredCupClaim, true)
})

test('aborted verification stops before opening a session', async () => {
  const controller = new AbortController()
  let calls = 0
  await assert.rejects(
    verifyCup(
      target,
      instance,
      async ([service]) => {
        calls++
        if (service === 'sts') return sts
        controller.abort()
        return ec2
      },
      controller.signal,
    ),
    { name: 'AbortError' },
  )
  assert.equal(calls, 2)
})

test('a missing, modified, shared or linked Cup check fails before starting the AWS CLI', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'piteser-cup-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'cashmine-cup-check.sh')
  const start = () => cupSession(directory, ['--version'], signal)
  await assert.rejects(start, { code: 'ENOENT' })
  writeFileSync(path, 'exit 0\n', { mode: 0o600 })
  await assert.rejects(start, /Unexpected check version/)
  chmodSync(path, 0o644)
  await assert.rejects(start, /Unsafe check file/)
  rmSync(path)
  const linked = join(directory, 'other')
  writeFileSync(linked, 'exit 0\n', { mode: 0o600 })
  symlinkSync(linked, path)
  await assert.rejects(start, { code: 'ELOOP' })
})
