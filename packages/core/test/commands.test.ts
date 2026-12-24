import assert from 'node:assert/strict'
import { test } from 'node:test'
import { onMessage } from '@piteser/core'

test('commands only need text and match whole words without regard to case', () => {
  assert.equal(onMessage({ text: 'PiNg' }), 'Pong! Slack is connected.')
  assert.equal(onMessage({ text: 'HELP' }), 'Send ping to test the Slack connection.')
  assert.equal(onMessage({ text: 'ping later' }), null)
})
