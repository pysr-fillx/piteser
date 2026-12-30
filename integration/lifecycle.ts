import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { WebSocketServer } from 'ws'
import { env, settings } from '../demo/fixture.ts'
import { ready } from '../ops/service.mts'

// Exercise the production CLI and IPC handshake with a loopback Slack connection.
// Inject only the network boundary into the child. Its environment has no user tokens.
async function launch(t: TestContext) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  t.after(() => {
    for (const client of server.clients) client.terminate()
    server.close()
  })
  server.on('connection', (socket) => {
    socket.send(JSON.stringify({ type: 'hello', connection_info: { app_id: settings.appId } }))
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const worker = spawn(process.execPath, ['--import', './demo/mock-slack.ts', 'src/main.js'], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: {
      ...env,
      // The checks share only compiled modules. Each listener still starts
      // its own in-memory store, connection and IPC handshake.
      NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE,
      PITESER_DATA_DIR: ':memory:',
      PITESER_POOL_KEY_FILE: '/dev/null',
      MOCK_SLACK_PORT: String(address.port),
    },
  })
  t.after(() => {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL')
  })
  await ready(worker, 6000, 25)
  assert.equal(server.clients.size, 1)
  return worker
}

for (const mode of ['SIGTERM', 'supervisor disconnect']) {
  test('the production listener exits cleanly on ' + mode, async (t) => {
    const worker = await launch(t)
    const exit = once(worker, 'exit', { signal: AbortSignal.timeout(3000) })
    if (mode === 'SIGTERM') worker.kill('SIGTERM')
    else worker.disconnect()
    assert.deepEqual(await exit, [0, null])
  })
}
