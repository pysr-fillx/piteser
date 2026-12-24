import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writingStats } from '@piteser/core'
import { ownerExamples } from '../apps/web/src/owner-examples.ts'

test('writing counts ignore blank samples and count each feature once per message', () => {
  const messages = Object.freeze(['Hi 👩🏽‍💻!', 'Are you there?\nOK?', '  ', 'hiatus'])
  assert.deepEqual(writingStats(messages), {
    messages: 3,
    averageWords: 2,
    averageCharacters: 9.7,
    withEmoji: 1,
    withLineBreak: 1,
    withQuestion: 1,
    withExclamation: 1,
    withGreeting: 1,
  })
})

test('counts visible characters, word boundaries and common punctuation across scripts', () => {
  assert.equal(writingStats(['👨‍👩‍👧‍👧', '🇹🇭', 'A\u0301']).averageCharacters, 1)
  const stats = writingStats(['สวัสดีครับ 👋', 'こんにちは！', 'مرحبا؟', '你好？'])
  assert.equal(stats.withGreeting, 4)
  assert.equal(stats.withQuestion, 2)
  assert.equal(stats.withExclamation, 1)
  assert.equal(stats.withEmoji, 1)
  assert.ok(stats.averageWords >= 1)
})

test('an empty selection has no inferred guidance or unavailable averages', () => {
  const { guidance, stats } = ownerExamples(['  ', '\n'])
  assert.deepEqual(guidance, [])
  assert.ok(Object.values(stats).every((value) => value === 0))
})

test('independent owner examples produce local suggestions without echoing input', () => {
  const sample = 'private-example-no-room-access'
  const result = ownerExamples([`Hey!\n${sample} ready? 👋`, 'Hi!\nAll set? 🤝'])
  assert.ok(result.guidance.includes('Open with a short greeting.'))
  assert.ok(result.guidance.includes('Put separate ideas on separate lines.'))
  assert.ok(result.guidance.includes('Use an emoji to convey tone.'))
  assert.ok(!JSON.stringify(result).includes(sample))
  assert.deepEqual(ownerExamples(['Thanks']).guidance, [
    'Try a one-word reply.',
    'Keep the reply text-only.',
  ])
  assert.equal(ownerExamples([]).stats.messages, 0)
})
