import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('Luna reviewer shares only selected committed files and rejects a model substitution', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'piteser-review-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', args, {
      cwd,
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }).trim()
  git('init', '--template=', '--quiet')
  const selected = join(cwd, 'view.ts')
  const original = 'export const focus = true'
  writeFileSync(selected, original)
  writeFileSync(join(cwd, 'other.ts'), 'unrelated private content')
  git('add', 'view.ts', 'other.ts')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'fixture')
  const baseCommit = git('rev-parse', 'HEAD')
  writeFileSync(selected, 'unreviewed local edit')
  const summary = 'view.ts needs a keyboard focus check.'
  const bodies: string[] = []
  const server = createServer(async (req, res) => {
    bodies.push(await text(req))
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify({
        model: bodies.length === 1 ? 'gpt-6-luna' : 'different-model',
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: summary } }],
      }),
    )
  })
  server.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const endpoint = 'http://127.0.0.1:' + address.port + '/v1/chat/completions'
  const runner = fileURLToPath(new URL('../ops/review-runner.mts', import.meta.url))
  const task = 'Review the focus behavior.'
  async function review(runId: number, path: string) {
    const child = spawn(process.execPath, [runner, path], {
      cwd,
      env: { PITESER_WORK_AGENT_URL: endpoint },
      timeout: 15000,
    })
    child.stdin.end(
      JSON.stringify({ runId, workId: 1, workVersion: 3, agentId: 'design', task, baseCommit }),
    )
    const [[code], output, errors] = await Promise.all([
      once(child, 'close'),
      text(child.stdout),
      text(child.stderr),
    ])
    return { code, output, errors }
  }

  const first = await review(1, 'view.ts')
  assert.equal(first.code, 0, first.errors)
  assert.deepEqual(JSON.parse(first.output), { summary })
  assert.equal(readFileSync(join(cwd, 'piteser-review-1.md'), 'utf8'), summary + '\n')
  const request = JSON.parse(bodies[0]!)
  assert.equal(request.model, 'gpt-6-luna')
  assert.equal(request.tools, undefined)
  assert.deepEqual(JSON.parse(request.messages[1].content), {
    task,
    files: [{ path: 'view.ts', text: original }],
  })
  assert.doesNotMatch(bodies[0]!, /unrelated private content|unreviewed local edit/)
  for (const [id, path] of [
    [2, 'view.ts'],
    [3, '../other.ts'],
  ] as const) {
    const result = await review(id, path)
    assert.equal(result.code, 1)
    assert.equal(result.output, '')
    assert.doesNotMatch(result.errors, /keyboard focus|unrelated private content/)
    assert.equal(existsSync(join(cwd, 'piteser-review-' + id + '.md')), false)
  }
  assert.equal(bodies.length, 2)
})
