import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boardTakeaway } from '@piteser/core'

test('lead with the decision even in reports saved before takeaways', () => {
  for (const [report, expected] of [
    [
      '## Engineer — assessment\n\n**Status: Sender unverified. Migration pending.**',
      'Sender unverified.',
    ],
    ['## Decision — Verify the schedule first\n\nMore context.', 'Verify the schedule first'],
    ['**Decision:** Use `worker.ts`. The other job is daily.', 'Use worker.ts.'],
    [
      '# Notes\n| File | Line |\n\n- Check the [schedule](https://example.com).',
      'Check the schedule.',
    ],
    ['```ts\ndoSomething()\n```\nThe release passed.', 'The release passed.'],
    ['Keep it short.', 'Keep it short.'],
    ['ตรวจสอบแล้ว。รายละเอียด', 'ตรวจสอบแล้ว。'],
  ] as const)
    assert.equal(boardTakeaway(report), expected)
})

test('takeaways respect word and emoji boundaries and do not grow with detail', () => {
  const text = 'Read this sentence instead of a whole essay. '
  assert.equal(boardTakeaway(text.repeat(100)), text.trim())
  assert.equal(
    boardTakeaway('Short ' + 'words '.repeat(100)),
    'Short ' + 'words '.repeat(19).trim() + '…',
  )
  const symbol = '👩🏽‍💻'
  const heading = boardTakeaway(symbol.repeat(80))
  assert.ok(heading.length <= 120 && heading.endsWith('…'))
  assert.equal(heading.slice(0, -1).replaceAll(symbol, ''), '')
})
