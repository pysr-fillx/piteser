import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { approved, isCommit, releaseStore } from '../ops/releases.mjs'
import { ready, stop, switchRelease } from '../ops/service.mjs'

const sha = 'a'.repeat(40)
const green = {
  event: 'push', head_branch: 'main', head_sha: sha,
  status: 'completed', conclusion: 'success',
  repository: { id: 1509878906 }, head_repository: { id: 1509878906 },
  path: '.github/workflows/ci.yml', workflow_id: 466634821
}

test('only a successful CI push on the exact main commit can be deployed', () => {
  assert.equal(approved(green, sha), true)
  assert.equal(approved(undefined, sha), false)
  for (const replacement of [
    { head_sha: 'b'.repeat(40) }, { event: 'pull_request' }, { event: 'workflow_dispatch' },
    { head_branch: 'feature' }, { status: 'in_progress' }, { conclusion: 'failure' },
    { conclusion: 'cancelled' }, { conclusion: 'skipped' }, { repository: { id: 1 } },
    { head_repository: { id: 2 } }, { workflow_id: 3 }, { path: '.github/workflows/other.yml' }
  ]) assert.equal(approved({ ...green, ...replacement }, sha), false)
})

test('invalid release paths are rejected before disk or network access', () => {
  const store = releaseStore('/tmp/example', '/unused')
  assert.equal(store.folder(sha), '/tmp/example/releases/' + sha)
  for (const name of [null, '', '0123456', 'a'.repeat(41), '../main', 'x'.repeat(40), '-c', sha + '/..']) {
    assert.equal(isCommit(name), false)
    assert.throws(() => store.folder(name))
  }
})

function child(script) {
  return spawn(process.execPath, ['--input-type=module', '--eval', script], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  })
}

test('the supervisor waits for a ready signal, then gracefully stops the listener', async t => {
  const worker = child(`process.on('SIGTERM', () => process.exit(0))
    setInterval(() => {}, 1000)
    process.send({type: 'ready'})`)
  t.after(() => stop(worker))
  await ready(worker, 5000, 25)
  await stop(worker)
  assert.equal(worker.exitCode, 0)
})

test('a failed handshake, a timeout or an immediate crash never marks a release live', async t => {
  for (const [script, timeout] of [
    ['process.exit(1)', 5000],
    ['process.send({type: "booting"}); setInterval(() => {}, 1000)', 400],
    ['process.send({type: "ready"}, () => process.exit(1))', 5000]
  ]) {
    const worker = child(script)
    t.after(() => stop(worker))
    await assert.rejects(ready(worker, timeout, 400), /failed to become ready/)
    await stop(worker)
  }
})

test('a candidate failing after launch is stopped before restoring the old service', async () => {
  let active = 'old'
  const steps = []
  const listener = {
    async stop() { steps.push('stop ' + active); active = undefined },
    async start(version) {
      assert.equal(active, undefined, 'overlapping Slack listeners')
      steps.push('start ' + version)
      active = version
      if (version === 'broken') throw new Error('startup failed')
    }
  }
  assert.equal(await switchRelease('old', 'broken', listener), false)
  assert.equal(active, 'old')
  assert.deepEqual(steps, ['stop old', 'start broken', 'stop broken', 'start old'])
  assert.equal(await switchRelease('old', 'new', listener), true)
  assert.equal(active, 'new')
})

test('a failed first deployment stops its candidate and reports no working release', async () => {
  let stopped = 0
  await assert.rejects(switchRelease(undefined, 'broken', {
    async start() { throw new Error('missing credentials') },
    async stop() { stopped++ }
  }), /No working release/)
  assert.equal(stopped, 2)
})
