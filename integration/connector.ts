import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

test('full Bolt Socket Mode loop on localhost', () => {
  const output = execFileSync(process.execPath, ['demo/run.ts'], {
    encoding: 'utf8',
    timeout: 12000,
  })
  assert.match(output, /four acknowledgments/)
})
