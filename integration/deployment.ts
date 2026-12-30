import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { ready, stop } from '../ops/service.mts'

function child(script: string) {
  return spawn(process.execPath, ['--input-type=module', '--eval', script], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
}

test('the supervisor waits for a ready signal, then gracefully stops the listener', async (t) => {
  const worker = child(`process.on('SIGTERM', () => process.exit(0))
    setInterval(() => {}, 1000)
    process.send({type: 'ready'})`)
  t.after(() => stop(worker))
  await ready(worker, 5000, 25)
  await stop(worker)
  assert.equal(worker.exitCode, 0)
})

test('a failed handshake, a timeout or an immediate crash never marks a release live', async (t) => {
  for (const [script, timeout] of [
    ['process.exit(1)', 5000],
    ['process.send({type: "booting"}); setInterval(() => {}, 1000)', 400],
    ['process.send({type: "ready"}, () => process.exit(1))', 5000],
  ] as const) {
    const worker = child(script)
    t.after(() => stop(worker))
    await assert.rejects(ready(worker, timeout, 400), /failed to become ready/)
    await stop(worker)
  }
})
