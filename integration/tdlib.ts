import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { nativeVersion, openScribe } from '@piteser/telegram/personal'

test('the native binding loads offline with no client and noninteractive CLI login never asks for secrets', async () => {
  assert.equal(await nativeVersion(), '1.8.72')
  assert.throws(
    () =>
      execFileSync(process.execPath, ['apps/bot/src/telegram-login.ts'], {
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

test('personal access is opt-in and a missing or invalid configuration never opens a client', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'telegram-personal-config-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'config.json')
  const env = { PITESER_TDLIB: '1', PITESER_TDLIB_CONFIG: file }
  assert.equal(await openScribe({}, directory), undefined)
  assert.equal(await openScribe(env, directory), 'login')
  await writeFile(file, '{}', { mode: 0o600 })
  assert.equal(await openScribe(env, directory), 'unavailable')
  assert.deepEqual(await readdir(directory), ['config.json'])
})
