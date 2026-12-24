import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { WebSocketServer, type WebSocket } from 'ws'
import { createSlackConnector, type SlackFetch } from '@piteser/slack'
import { onMessage } from '@piteser/core'
import { auth, settings, message, mention } from './fixture.ts'

const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
await once(server, 'listening')
const address = server.address()
assert.ok(address && typeof address === 'object')
const socketUrl = 'ws://127.0.0.1:' + address.port
const acks = new Set<string>()
const posts: Record<string, string>[] = []
let socket: WebSocket | undefined
server.on('connection', (connection) => {
  socket = connection
  socket.on('message', (data) => {
    assert.ok(Buffer.isBuffer(data))
    const ack: unknown = JSON.parse(data.toString('utf8'))
    assert.ok(
      ack && typeof ack === 'object' && 'envelope_id' in ack && typeof ack.envelope_id === 'string',
    )
    acks.add(ack.envelope_id)
  })
  socket.send(JSON.stringify({ type: 'hello', connection_info: { app_id: settings.appId } }))
})

// Handle every Slack Web API method in memory. No request passes through.
const fakeApi: SlackFetch = async (url, init) => {
  assert.ok(init)
  const method = new URL(url).pathname.split('/').at(-1)
  const credential = method === 'apps.connections.open' ? settings.appToken : settings.botToken
  assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + credential)
  if (method === 'auth.test')
    return Response.json(auth, {
      headers: { 'x-oauth-scopes': 'app_mentions:read,chat:write,im:history' },
    })
  if (method === 'apps.connections.open') {
    return Response.json({ ok: true, url: socketUrl })
  }
  if (method === 'chat.postMessage') {
    assert.ok(typeof init.body === 'string')
    posts.push(Object.fromEntries(new URLSearchParams(init.body)))
    return Response.json({ ok: true, ts: '1731000001.000010' })
  }
  throw new Error('Unexpected API method')
}

let connector: Awaited<ReturnType<typeof createSlackConnector>> | undefined
try {
  console.log('Local demo · real Slack Bolt SDK, simulated workspace')
  connector = await createSlackConnector(settings, onMessage, { fetchImpl: fakeApi })
  await connector.start()
  assert.ok(socket)
  const cases = [
    ['Owner DM', message(), 1],
    ['Repeated delivery', message(), 1],
    ['Another member', message({ user: 'UOTHER' }, { event_id: 'Ev3' }), 1],
    ['Owner @mention', mention, 2],
  ] as const
  for (const [label, body, expected] of cases) {
    const before = posts.length
    socket.send(JSON.stringify({ type: 'events_api', envelope_id: label, payload: body }))
    const until = Date.now() + 3000
    while ((!acks.has(label) || posts.length < expected) && Date.now() < until) await sleep(10)
    assert.ok(acks.has(label), label + ' missing acknowledgment')
    assert.equal(posts.length, expected, label)
    console.log(label.padEnd(20), before === expected ? 'No reply' : posts.at(-1)?.text)
  }
  assert.deepEqual(
    posts.map((p) => [p.channel, p.thread_ts]),
    [
      ['DDM', message().event.ts],
      ['CTEST', mention.event.thread_ts],
    ],
  )
  assert.ok(posts.every((p) => p.text === 'Pong! Slack is connected.'))
  console.log('Passed · four acknowledgments, two correctly threaded replies, no Slack traffic.')
} finally {
  if (connector && socket) {
    const closed = once(socket, 'close', { signal: AbortSignal.timeout(2000) })
    await connector.stop()
    await closed
  }
  for (const client of server.clients) client.terminate()
  server.close()
}
