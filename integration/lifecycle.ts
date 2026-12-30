import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { WebSocketServer } from 'ws'
import { env, message, settings } from '../demo/fixture.ts'
import { ready, stop } from '../ops/service.mts'

// Exercise the production CLI and IPC handshake with a loopback Slack connection.
// Inject only the network boundary into the child. Its environment has no user tokens.
async function launch(t: TestContext, overrides: NodeJS.ProcessEnv = {}) {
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
  const worker = spawn(process.execPath, ['--import', './demo/mock-channels.ts', 'src/main.js'], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: {
      ...env,
      PITESER_DATA_DIR: ':memory:',
      MOCK_SLACK_PORT: String(address.port),
      ...overrides,
    },
  })
  t.after(() => {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL')
  })
  const reports: unknown[] = []
  const polled = Promise.withResolvers<void>()
  worker.on('message', (event: { type: string }) => {
    if (event.type === 'polled') polled.resolve()
    else if (event.type !== 'ready') reports.push(event)
  })
  await ready(worker, 6000, 25)
  assert.equal(server.clients.size, 1)
  const socket = server.clients.values().next().value!
  return { worker, socket, reports, polled: polled.promise }
}

for (const mode of ['SIGTERM', 'supervisor disconnect']) {
  test('the production listener exits cleanly on ' + mode, async (t) => {
    const { worker } = await launch(t)
    const exit = once(worker, 'exit', { signal: AbortSignal.timeout(3000) })
    if (mode === 'SIGTERM') worker.kill('SIGTERM')
    else worker.disconnect()
    assert.deepEqual(await exit, [0, null])
  })
}

test(
  'one listener stores both sources without invoking any delivery API',
  { timeout: 12000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'piteser-combined-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const { worker, socket, reports, polled } = await launch(t, {
      PITESER_DATA_DIR: directory,
      TELEGRAM_BOT_TOKEN: '8:fixture',
      TELEGRAM_OWNER_ID: '7',
      PITESER_SLACK_AUTO_BOARD: '1',
      PITESER_SLACK_DECISIONS: '1',
    })
    try {
      await polled
      const ack = once(socket, 'message', { signal: AbortSignal.timeout(3000) })
      const payload = message({ text: 'ping' }, { event_id: '10' })
      socket.send(JSON.stringify({ type: 'events_api', envelope_id: 'one', payload }))
      const [data] = await ack
      assert.ok(Buffer.isBuffer(data))
      assert.deepEqual(JSON.parse(data.toString('utf8')), { envelope_id: 'one', payload: {} })
    } finally {
      await stop(worker)
    }
    assert.deepEqual(reports, [])
    assert.equal(worker.exitCode, 0)
    const db = new DatabaseSync(join(directory, 'events.sqlite'), { readOnly: true })
    try {
      const rows = db.prepare('SELECT source, event_id, text FROM events ORDER BY seq').all()
      assert.deepEqual(
        rows.map((row) => [row.source, row.event_id, row.text]),
        [
          ['telegram', '10', 'ask this must be stored only'],
          ['telegram', '14', 'owner photo'],
          ['slack', '10', 'ping'],
        ],
      )
    } finally {
      db.close()
    }
  },
)
