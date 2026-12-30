import assert from 'node:assert/strict'
import { createIngestor } from '@piteser/core'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { WebSocketServer, type WebSocket } from 'ws'
import { createSlackConnector, type SlackFetch } from '@piteser/slack'
import { EventStore } from '../apps/bot/src/store.ts'
import { auth, settings, message, mention } from './fixture.ts'

const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
await once(server, 'listening')
const address = server.address()
assert.ok(address && typeof address === 'object')
const socketUrl = 'ws://127.0.0.1:' + address.port
let socket: WebSocket | undefined
server.on('connection', (connection) => {
  socket = connection
  socket.send(JSON.stringify({ type: 'hello', connection_info: { app_id: settings.appId } }))
})

// Handle every Slack Web API method in memory. No request passes through.
const calls: string[] = []
const fakeApi: SlackFetch = async (url, init) => {
  assert.ok(init)
  const method = new URL(url).pathname.split('/').at(-1)!
  calls.push(method)
  const credential = method === 'apps.connections.open' ? settings.appToken : settings.botToken
  assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + credential)
  if (method === 'auth.test')
    return Response.json(auth, {
      headers: { 'x-oauth-scopes': 'app_mentions:read,im:history' },
    })
  if (method === 'apps.connections.open') return Response.json({ ok: true, url: socketUrl })
  throw new Error('Unexpected API method')
}

const directory = await mkdtemp(join(tmpdir(), 'piteser-demo-'))
const store = new EventStore(directory)
const reader = new DatabaseSync(join(directory, 'events.sqlite'), { readOnly: true })
const connector = createSlackConnector(settings, { fetchImpl: fakeApi })
const sink = createIngestor(store.append)
try {
  await connector.start(sink.ingest)
  assert.ok(socket)
  const cases = [
    ['Owner DM', message(), 1],
    ['Repeated delivery', message(), 1],
    ['Another member DM', message({ user: 'UOTHER' }, { event_id: 'Ev3' }), 1],
    ['Owner mention', mention, 2],
  ] as const
  for (const [label, body, expected] of cases) {
    const ack: Promise<unknown[]> = once(socket, 'message', { signal: AbortSignal.timeout(3000) })
    socket.send(JSON.stringify({ type: 'events_api', envelope_id: label, payload: body }))
    const [data] = await ack
    assert.ok(Buffer.isBuffer(data))
    assert.deepEqual(JSON.parse(data.toString('utf8')), { envelope_id: label, payload: {} })
    const count = reader.prepare('SELECT count(*) AS n FROM events').get()?.n
    assert.equal(count, expected, label)
    console.log(label.padEnd(20), count, 'stored in total')
  }
  assert.deepEqual(sink.counts, { stored: 2, duplicate: 1, ignored: 1, invalid: 0 })
  assert.deepEqual(calls, ['auth.test', 'apps.connections.open'])
  console.log(
    'Passed · four acknowledgments, two stored events, zero replies. No live Slack traffic.',
  )
} finally {
  await connector.stop()
  for (const client of server.clients) client.terminate()
  server.close()
  reader.close()
  store.close()
  await rm(directory, { recursive: true, force: true })
}
