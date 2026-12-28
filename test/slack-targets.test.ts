import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { readSlackTargets } from '../packages/agent/src/slack-targets.ts'

const target = {
  channelId: 'C123',
  channel: 'cashmine-analytics',
  title: 'Weekly analytics',
  botId: 'B456',
  offsetMinutes: 420,
}
const rule = { project: 'cashmine', ...target }
const createdAt = Date.parse('2026-12-25T00:00:00Z')
const brief =
  'The "Weekly analytics" post that arrives every Monday. Target: Slack channel #cashmine-analytics (please create it). From the next post (Mon Dec 28) send it to Slack.'

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'piteser-slack-targets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'rules.json')
  function load(rules: unknown = [rule]) {
    writeFileSync(file, JSON.stringify(rules), { mode: 0o600 })
    return readSlackTargets(file)
  }
  return { file, load }
}

test('only the configured project, channel, sender and exact title can be selected', (t) => {
  const { load } = fixture(t)
  const select = load()!
  const expected = { ...target, date: '2026-12-28' }
  assert.deepEqual(select('cashmine', brief, createdAt), expected)
  const weekly = load([{ ...rule, period: 'previous_week' }])!
  assert.equal(weekly('cashmine', brief, createdAt)?.period, 'previous_week')
  for (const channel of ['<#C123>', '<#C123|cashmine-analytics>', '#cashmine-analytics.']) {
    assert.deepEqual(
      select('cashmine', 'Weekly analytics ' + channel + ' 2026-12-28', createdAt),
      expected,
    )
  }
  assert.equal(select('fillx', brief, createdAt), undefined)
  for (const channel of [
    '<#C124|cashmine-analytics>',
    '<#C123|other>',
    '#cashmine-analytics-more',
    'cashmine-analytics',
    '#cashmine-analytics #other',
    'https://example.org/#cashmine-analytics',
  ]) {
    assert.equal(
      select('cashmine', brief.replace('#cashmine-analytics', channel), createdAt),
      undefined,
    )
  }
  for (const title of [
    'Biweekly analytics',
    'Weekly analytics-test',
    'analytics',
    'Weekly analytics1',
  ]) {
    assert.equal(select('cashmine', brief.replace('Weekly analytics', title), createdAt), undefined)
  }
  const conflict = load([rule, { ...rule, botId: 'B999' }])!
  assert.equal(conflict('cashmine', brief, createdAt), undefined)
  const literal = load([{ ...rule, title: 'Test (A+B)' }])!
  assert.equal(
    literal('cashmine', brief.replace('Weekly analytics', 'Test (A+B)'), createdAt)?.title,
    'Test (A+B)',
  )
  assert.equal(
    literal('cashmine', brief.replace('Weekly analytics', 'Test AB'), createdAt),
    undefined,
  )
})

test('select one calendar day, anchored to post creation across year boundaries', (t) => {
  const select = fixture(t).load()!
  function date(when: string, at = createdAt) {
    return select('cashmine', 'Weekly analytics #cashmine-analytics ' + when, at)?.date
  }
  assert.equal(date('Mon Jan 4'), '2027-01-04')
  assert.equal(date('Dec 28', Date.parse('2027-01-03T00:00:00Z')), '2026-12-28')
  assert.equal(date('Thursday, February 29, 2024'), '2024-02-29')
  assert.equal(date('Sept. 5,2022'), '2022-09-05')
  assert.equal(date('mon dec 28 and 2026-12-28'), '2026-12-28')
  assert.equal(date(brief + '\n' + brief), '2026-12-28')
  for (const when of [
    'Monday',
    '',
    'Feb 29',
    'Dec 32',
    '2026-02-29',
    'Tue Dec 28',
    'Dec 28–30',
    'Dec 28 and 29',
    'Dec 28 to 29',
    '2026-12-28 or 29',
    '2026-12-28 or Dec 29',
    'Dec 28, 2025 or Dec 28',
    'Feb 30 and 2026-12-28',
    '2026-12-28/2026-12-29',
  ]) {
    assert.equal(date(when), undefined, when)
  }
})

test('missing, unsafe or malformed approval files disable lookups', (t) => {
  const { file, load } = fixture(t)
  assert.equal(readSlackTargets(file), undefined)
  const warn = t.mock.method(console, 'warn', () => {})
  for (const bad of [
    { botId: 'U123' },
    { project: 'any' },
    { channelId: 'D123' },
    { channel: 'other/' },
    { title: '' },
    { offsetMinutes: 841 },
    { date: '2026-12-28' },
    { token: 'private-value' },
  ]) {
    assert.equal(load([rule, { ...rule, ...bad }]), undefined)
  }
  assert.equal(load(Array(33).fill(rule)), undefined)
  assert.equal(load('x'.repeat(16384)), undefined)
  assert.ok(load())
  symlinkSync(file, file + '.link')
  assert.equal(readSlackTargets(file + '.link'), undefined)
  chmodSync(file, 0o640)
  assert.equal(readSlackTargets(file), undefined)
  assert(!JSON.stringify(warn.mock.calls.map((c) => c.arguments)).includes('private-value'))
})
