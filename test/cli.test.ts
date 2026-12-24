import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { auth, env } from '../demo/fixture.ts'

test('init copies the private template once and preserves existing settings', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'piteser-init-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const config = join(cwd, '.env')
  const init = () =>
    execFileSync(process.execPath, [resolve('apps/bot/src/init.ts')], { cwd, env: {} })
  init()
  assert.equal(await readFile(config, 'utf8'), await readFile('.env.example', 'utf8'))
  assert.equal((await stat(config)).mode & 0o777, 0o600)
  await writeFile(config, 'existing settings')
  init()
  assert.equal(await readFile(config, 'utf8'), 'existing settings')
})

// This suite also runs with production dependencies only. Exercise the same path
// as an installed supervisor, with no network access or real Slack credentials.
test('the deployed doctor runs auth.test without opening a listener', () => {
  const mock = `
    globalThis.fetch = async url => {
      if (new URL(url).pathname !== '/api/auth.test') throw new Error('Unexpected API call')
      return Response.json(${JSON.stringify(auth)})
    }
  `
  const output = execFileSync(
    process.execPath,
    ['--import', 'data:text/javascript,' + encodeURIComponent(mock), 'src/main.js', '--doctor'],
    { env, encoding: 'utf8', timeout: 6000 },
  )
  assert.match(output, /verified through Slack auth.test/)
  assert.match(output, /No message sent/)
})

test('the CLI reports the invalid setting without revealing its value', () => {
  const result = spawnSync(process.execPath, ['src/main.js', '--doctor'], {
    env: { ...env, SLACK_APP_TOKEN: 'bad-value' },
    encoding: 'utf8',
    timeout: 6000,
  })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr.trim(), 'Check SLACK_APP_TOKEN in .env.')
})
