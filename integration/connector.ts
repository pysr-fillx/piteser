import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

test('Socket Mode stores messages before empty acknowledgments and makes no reply calls', () => {
  const output = execFileSync(process.execPath, ['demo/run.ts'], {
    encoding: 'utf8',
    timeout: 12000,
  })
  assert.match(output, /four acknowledgments, two stored events, zero replies/)
})
