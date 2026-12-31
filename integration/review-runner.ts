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

test('Astra reviewer requests xhigh reasoning on selected committed files and rejects a Luna response', async (t) => {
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
  let answer = summary
  const bodies: string[] = []
  const server = createServer(async (req, res) => {
    bodies.push(await text(req))
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify({
        model:
          bodies.length === 2 ? 'gpt-6-luna' : bodies.length === 3 ? 'next-model' : 'gpt-6.3-astra',
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: answer } }],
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
  async function review(
    runId: number,
    path: string,
    model = 'gpt-6.3-astra',
    mode?: '--edit' | '--verify' | '--verify-report' | 'report',
    evidence?: string,
  ) {
    const child = spawn(
      process.execPath,
      [runner, ...(mode && mode !== 'report' ? [mode] : []), ...(path ? [path] : [])],
      {
        cwd,
        env: {
          PITESER_WORK_AGENT_URL: endpoint,
          PITESER_WORK_AGENT_MODEL: 'gpt-6-luna',
          ...(evidence && { PITESER_WORK_REVIEW_EVIDENCE_FILE: evidence }),
        },
        timeout: 15000,
      },
    )
    child.stdin.end(
      JSON.stringify({
        runId,
        workId: 1,
        workVersion: 3,
        agentId: 'design',
        task,
        baseCommit,
        model,
        reasoningEffort: 'xhigh',
        ...(mode && {
          automation: {
            objective: 'Enable focus.',
            acceptanceCriteria: ['Focus is on.'],
            notes: ['Prior recommendation.'],
            feedback: 'Previous check failed.',
            attempt: 2,
          },
        }),
      }),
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
  assert.deepEqual(JSON.parse(first.output), { model: 'gpt-6.3-astra', summary })
  assert.equal(readFileSync(join(cwd, 'piteser-review-1.md'), 'utf8'), summary + '\n')
  const request = JSON.parse(bodies[0]!)
  assert.equal(request.model, 'gpt-6.3-astra')
  assert.equal(request.reasoning_effort, 'xhigh')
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
  const upgraded = await review(4, 'view.ts', 'next-model')
  assert.equal(upgraded.code, 0, upgraded.errors)
  assert.equal(JSON.parse(bodies[2]!).model, 'next-model')
  assert.deepEqual(JSON.parse(upgraded.output), { model: 'next-model', summary })

  const edit = { path: 'view.ts', before: 'false', after: 'true' }
  writeFileSync(selected, 'export const focus = false')
  answer = JSON.stringify({ summary, edits: [edit, { ...edit, path: 'other.ts' }] })
  assert.equal((await review(5, 'view.ts', undefined, '--edit')).code, 1)
  assert.equal(readFileSync(selected, 'utf8'), 'export const focus = false')
  assert.equal(readFileSync(join(cwd, 'other.ts'), 'utf8'), 'unrelated private content')
  answer = JSON.stringify({ summary: 'Enabled focus.', edits: [edit] })
  const fixed = await review(6, 'view.ts', undefined, '--edit')
  assert.equal(fixed.code, 0, fixed.errors)
  assert.equal(readFileSync(selected, 'utf8'), original)
  const requestEdit = JSON.parse(bodies.at(-1)!)
  assert.equal(JSON.parse(requestEdit.messages[1].content).feedback, 'Previous check failed.')
  assert.equal(requestEdit.reasoning_effort, 'xhigh')
  const proof = { path: 'view.ts', excerpt: 'focus = true', reason: 'Focus is enabled.' }
  for (const evidence of [['unverified'], [{ ...proof, excerpt: 'missing' }], [proof, proof]]) {
    answer = JSON.stringify({ status: 'passed', evidence })
    assert.equal((await review(6, 'view.ts', undefined, '--verify')).code, 1)
  }
  answer = JSON.stringify({ status: 'passed', evidence: [proof] })
  const verdict = await review(6, 'view.ts', undefined, '--verify')
  assert.equal(verdict.code, 0, verdict.errors)
  assert.deepEqual(JSON.parse(verdict.output), {
    status: 'passed',
    evidence: ['view.ts:1 · Focus is enabled.'],
  })
  assert.doesNotMatch(bodies.at(-1)!, /Previous check failed|Prior recommendation|Enabled focus\./)
  assert.equal(JSON.parse(bodies.at(-1)!).reasoning_effort, 'xhigh')
  const largePrefix = 'private unselected text'.repeat(2000) + '\n'
  const largeSuffix = '\nprivate ending'
  writeFileSync(selected, largePrefix + 'export const focus = false' + largeSuffix)
  answer = JSON.stringify({ summary: 'Fix focus', edits: [edit] })
  const section = await review(6, 'view.ts:2-2', undefined, '--edit')
  assert.equal(section.code, 0, section.errors)
  assert.equal(readFileSync(selected, 'utf8'), largePrefix + original + largeSuffix)
  assert.doesNotMatch(bodies.at(-1)!, /private unselected|private ending/)
  answer = JSON.stringify({ status: 'passed', evidence: [proof] })
  assert.deepEqual(
    JSON.parse((await review(6, 'view.ts:2-2', undefined, '--verify')).output).evidence,
    ['view.ts:2 · Focus is enabled.'],
  )
  answer = JSON.stringify({
    summary: 'Out of scope',
    edits: [{ ...edit, before: 'private ending' }],
  })
  assert.equal((await review(6, 'view.ts:2-2', undefined, '--edit')).code, 1)
  assert.equal(readFileSync(selected, 'utf8'), largePrefix + original + largeSuffix)
  writeFileSync(selected, original)
  const host = mkdtempSync(join(tmpdir(), 'piteser-evidence-'))
  t.after(() => rmSync(host, { recursive: true, force: true }))
  const evidence = join(host, 'host.json')
  const receipt = {
    workId: 1,
    workVersion: 3,
    baseCommit,
    text: 'The recorded focus check passed.',
  }
  writeFileSync(evidence, JSON.stringify(receipt), { mode: 0o600 })
  answer = JSON.stringify({
    summary: 'New file.',
    edits: [{ path: 'focus.test.ts', before: '', after: 'assert(focus)' }],
  })
  assert.equal((await review(8, '+view.ts', undefined, '--edit')).code, 1)
  const created = await review(8, '+focus.test.ts', undefined, '--edit', evidence)
  assert.equal(created.code, 0, created.errors)
  assert.equal(readFileSync(join(cwd, 'focus.test.ts'), 'utf8'), 'assert(focus)')
  assert.match(bodies.at(-1)!, /recorded focus check passed/)
  answer = JSON.stringify({
    summary: 'Bad write.',
    edits: [{ path: 'host-evidence.txt', before: receipt.text, after: 'changed' }],
  })
  assert.equal((await review(8, '+focus.test.ts', undefined, '--edit', evidence)).code, 1)
  assert.equal(existsSync(join(cwd, 'host-evidence.txt')), false)
  answer = 'Focus is enabled in view.ts.'
  assert.equal((await review(7, '', undefined, 'report', evidence)).code, 0)
  assert.match(bodies.at(-1)!, /recorded focus check passed/)
  const location = {
    path: 'piteser-review-7-2.md',
    excerpt: 'Focus is enabled',
    reason: 'Focus check recorded.',
  }
  answer = JSON.stringify({ status: 'passed', evidence: [location] })
  const checked = await review(7, '', undefined, '--verify-report', evidence)
  assert.equal(checked.code, 0, checked.errors)
  assert.deepEqual(JSON.parse(checked.output), {
    status: 'passed',
    evidence: ['piteser-review-7-2.md:1 · Focus check recorded.'],
  })
  assert.match(bodies.at(-1)!, /submittedReview/)
  const count = bodies.length
  for (const change of [{ workId: 3 }, { workVersion: 2 }, { baseCommit: 'b'.repeat(40) }]) {
    writeFileSync(evidence, JSON.stringify({ ...receipt, ...change }))
    assert.equal((await review(8, '', undefined, 'report', evidence)).code, 1)
  }
  assert.equal(bodies.length, count)
})
