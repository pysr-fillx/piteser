import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WebSocketServer } from 'ws'
import { auth, settings } from '../demo/fixture.js'
import { ready } from '../ops/service.mjs'

// Exercise the production CLI and IPC handshake with a loopback Slack connection.
// Inject only the network boundary into the child. Its environment has no user tokens.
async function launch(t) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  t.after(() => {
    for (const client of server.clients) client.terminate()
    server.close()
  })
  server.on('connection', socket => {
    socket.send(JSON.stringify({ type: 'hello', connection_info: { app_id: settings.appId } }))
  })
  const mock = `
    globalThis.fetch = async url => {
      const method = new URL(url).pathname.split('/').at(-1)
      if (method === 'auth.test') return Response.json(${JSON.stringify(auth)})
      if (method === 'apps.connections.open') {
        return Response.json({ ok: true, url: 'ws://127.0.0.1:${server.address().port}' })
      }
      throw new Error('Unexpected API call')
    }
  `
  const worker = spawn(process.execPath, [
    '--import', 'data:text/javascript,' + encodeURIComponent(mock), 'src/main.js'
  ], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: {
      SLACK_TEAM_ID: settings.teamId, SLACK_OWNER_ID: settings.ownerId,
      SLACK_BOT_TOKEN: settings.botToken, SLACK_APP_ID: settings.appId, SLACK_APP_TOKEN: settings.appToken
    }
  })
  t.after(() => {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL')
  })
  await ready(worker, 6000, 25)
  assert.equal(server.clients.size, 1)
  return worker
}

for (const mode of ['SIGTERM', 'supervisor disconnect']) {
  test('the production listener exits cleanly on ' + mode, async t => {
    const worker = await launch(t)
    const exit = once(worker, 'exit', { signal: AbortSignal.timeout(3000) })
    if (mode === 'SIGTERM') worker.kill('SIGTERM')
    else worker.disconnect()
    assert.deepEqual(await exit, [0, null])
  })
}
