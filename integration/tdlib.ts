import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { nativeVersion } from '../packages/telegram/src/runtime.ts'

test('the native binding loads offline with no client and noninteractive CLI login never asks for secrets', async () => {
  assert.equal(await nativeVersion(), '1.8.72')
  assert.throws(
    () =>
      execFileSync(process.execPath, ['src/main.js', '--telegram-login'], {
        env: {},
        stdio: 'pipe',
        timeout: 5000,
      }),
    (error: unknown) => {
      assert.ok(error && typeof error === 'object' && 'stderr' in error)
      assert.match(String(error.stderr), /interactive local terminal/)
      return true
    },
  )
})
