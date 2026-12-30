import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createAuthorizer } from '@piteser/core/authorization'
import { createPlatform, ownerRun } from '../apps/bot/src/platform.ts'

test('documented tools configuration lists local policy without executing provider commands', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tools-list-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const text = await readFile('docs/tools.md', 'utf8')
  const input = text.split('```json\n')[1]!.split('```')[0]!
  await writeFile(join(directory, 'tools.json'), input)
  const platform = createPlatform(directory, JSON.parse(input))
  const check = createAuthorizer(platform.policy)
  const context = ownerRun()
  const allowed = platform.tools.filter((t) => check(context, t.definition).allowed)
  assert.deepEqual(
    allowed.map((t) => t.definition.name),
    [
      'slack_read_thread',
      'slack_search',
      'github_runs',
      'github_failed_jobs',
      'github_checks',
      'aws_service_events',
    ],
  )
  for (const { definition } of platform.tools) {
    assert.equal(check({ ...context, audience: 'channel' }, definition).allowed, false)
    assert.equal(check({ ...context, actorId: 'monitor' }, definition).allowed, false)
  }
  const list = (on: string) =>
    execFileSync(process.execPath, ['apps/bot/src/tools-cli.ts', 'list'], {
      env: { PITESER_TOOLS: on, PITESER_DATA_DIR: directory, PATH: '' },
      stdio: 'pipe',
      encoding: 'utf8',
    })
  assert.throws(() => list('off'))
  assert.match(list('on'), /github_runs example\/api allowed/)
  assert.match(list('on'), /aws_logs .* denied/)
  await writeFile(join(directory, 'tools.json'), '{"unexpected":"secret"}')
  assert.throws(
    () => list('on'),
    (err: Error) => !err.message.includes('secret'),
  )
})
