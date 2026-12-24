import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { Agent, Store } from '@piteser/agent'
import {
  Scribe,
  ScribeError,
  openScribe,
  type Message,
  type RoomInfo,
  type ScribeNotice,
  type TelegramClient,
} from '@piteser/telegram'
import { listen } from '../apps/bot/src/http/web.ts'
import { Sessions } from '../apps/bot/src/http/sessions.ts'

const limits = { timeout: 6000 }
const scope = { accountId: '711', roomId: '-433' }
const owner = { session: 'paired-owner', active: () => true }
const account = { id: '711', name: 'Local owner' }
const info: RoomInfo = { id: '-433', name: 'Confidential room', type: 'group' }
const incoming: Message = {
  id: '72',
  text: 'Personal incoming',
  sender: 'Pat',
  outgoing: false,
  eligible: false,
  createdAt: 1,
}
const outgoing: Message = {
  id: '73',
  text: 'Hi there!',
  sender: 'You',
  outgoing: true,
  eligible: true,
  createdAt: 2,
}
const text = '  Exact text\nwith spaces 🏡  '
const generation = (error: unknown) =>
  error instanceof ScribeError && (error.status === 403 || error.status === 409)

async function directory(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'piteser-scribe-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function fixture(t: TestContext, overrides: Partial<TelegramClient> = {}, dir = ':memory:') {
  const events: ScribeNotice[] = []
  const seen: string[][] = []
  const sends: unknown[][] = []
  const calls: string[] = []
  const messages = [incoming, outgoing]
  let tick = 1700000000000
  let activity: (account: string, id: string) => void = () => {}
  let reset: () => void = () => {}
  let closed = false
  const client: TelegramClient = {
    async account() {
      return account
    },
    async rooms(offset, limit) {
      calls.push('list ' + offset + ' ' + limit)
      return { rooms: [info], more: false }
    },
    async room(id) {
      return id === scope.roomId ? info : undefined
    },
    async history(id, before) {
      calls.push('history ' + id)
      return before ? { messages: [] } : { messages, next: '72' }
    },
    async message(room, id) {
      calls.push('message ' + room + ' ' + id)
      return messages.find((m) => m.id === id)
    },
    async view(room, ids) {
      seen.push([room, ...ids])
    },
    async send(...args) {
      sends.push(args)
      return { status: 'sent', messageId: '101' }
    },
    onActivity(listener) {
      activity = listener
    },
    onReset(listener) {
      reset = listener
    },
    async close() {
      closed = true
    },
    ...overrides,
  }
  const scribe = new Scribe(client, { directory: dir, key: 'synthetic-test-key', now: () => tick })
  t.after(() => scribe.close())
  scribe.subscribe((n) => events.push(n))
  const list = async (auth = owner) => {
    const result = await scribe.request('GET /api/telegram', undefined, auth)
    assert.ok('rooms' in result)
    return result
  }
  const request = (operation: string, args: object = {}, auth = owner) =>
    scribe.request('POST /api/telegram/' + operation, { ...scope, ...args }, auth)
  const access = (approve = true) => request('access', { approve })
  const draft = async (data: object = {}) => {
    const result = await request('draft', { text, ...data })
    assert.ok('revision' in result)
    return result
  }
  const decide = (revision: string, approve = true, auth = owner) =>
    request('decide', { revision, approve }, auth)
  const start = async () => {
    await list()
    await access()
  }
  return {
    scribe,
    client,
    sends,
    seen,
    calls,
    events,
    messages,
    list,
    request,
    access,
    draft,
    decide,
    start,
    advance: () => (tick += 300001),
    activity: (account: string, id: string) => activity(account, id),
    reset: () => reset(),
    closed: () => closed,
  }
}

test(
  'discovery is metadata only, single-room grants gate history, visible receipts, local counts and activity',
  limits,
  async (t) => {
    const f = fixture(t)
    const other = { ...owner, session: 'second-pair' }
    const list = await f.list()
    assert.equal(list.status, 'ready')
    assert.deepEqual(list.rooms, [{ ...info, approved: false }])
    assert.deepEqual(f.calls, ['list 0 100'])
    assert.doesNotMatch(JSON.stringify(list), /Personal incoming|Hi there/)
    assert.ok('profileScope' in list)
    const second = await f.list(other)
    assert.ok('profileScope' in second)
    assert.notEqual(list.profileScope, second.profileScope)
    await assert.rejects(f.request('messages'), generation)
    await assert.rejects(f.request('draft', { text }), generation)
    await assert.rejects(f.request('access', { approve: true, roomId: '999' }), generation)
    await assert.rejects(f.request('access', { approve: true, accountId: '704' }), generation)
    await assert.rejects(f.request('access', { approve: true, roomIds: ['12'] }))
    f.activity(scope.accountId, scope.roomId)
    assert.equal(f.events.length, 0)
    await f.access()
    f.activity('555', scope.roomId)
    f.activity(scope.accountId, '-800')
    f.activity(scope.accountId, scope.roomId)
    assert.deepEqual(
      f.events.map((n) => n.type),
      ['room.approved', 'inbox.changed'],
    )
    assert.equal(
      f.calls.some((c) => c.startsWith('history')),
      false,
    )
    await assert.rejects(f.request('messages', { before: '20' }), { status: 400 })
    await assert.rejects(f.request('view', { messageIds: ['73'] }), generation)
    assert.deepEqual(await f.request('messages'), { messages: f.messages, next: '72' })
    assert.deepEqual(await f.request('messages', { before: '72' }), { messages: [] })
    assert.deepEqual(f.seen, [])
    await f.request('view', { messageIds: ['72'] })
    assert.deepEqual(f.seen, [[scope.roomId, '72']])
    await assert.rejects(f.request('view', { messageIds: ['73'] }, other), generation)
    await assert.rejects(f.request('style', { messageIds: ['73'] }))
    await assert.rejects(f.request('style', { messageIds: ['72'], original: true }), generation)
    const stats = await f.request('style', { messageIds: ['73'], original: true })
    assert.partialDeepStrictEqual(stats, { messages: 1, withGreeting: 1, withExclamation: 1 })
    assert.doesNotMatch(JSON.stringify(stats), /Hi there|Local owner|Confidential/)
    await f.access(false)
    f.activity(scope.accountId, scope.roomId)
    assert.equal(f.events.at(-1)?.type, 'room.revoked')
    await assert.rejects(f.request('messages'), generation)
    assert.equal(f.sends.length, 0)
  },
)

test(
  'a reconnecting device can detect a missed revoke and reapproval of the same room',
  limits,
  async (t) => {
    const f = fixture(t)
    const second = { ...owner, session: 'second-pair' }
    await f.list()
    await f.list(second)
    const decision = (approve: boolean) => f.request('access', { approve }, second)
    const version = async () => {
      const result = await decision(true)
      assert.ok('room' in result && 'accessVersion' in result.room)
      assert.match(result.room.accessVersion, /^[a-f0-9]{64}$/)
      return result.room.accessVersion
    }
    const initial = await version()
    assert.equal(await version(), initial)
    const first = (await f.list()).rooms[0]
    assert.deepEqual(first, { ...info, approved: true, accessVersion: initial })
    const preview = await f.draft()
    assert.deepEqual(preview.room, first)
    await f.request('messages')
    assert.deepEqual(await decision(false), { room: { ...info, approved: false } })
    const renewed = await version()
    assert.notEqual(renewed, initial)
    assert.deepEqual((await f.list()).rooms, [{ ...info, approved: true, accessVersion: renewed }])
    await assert.rejects(f.decide(preview.revision), generation)
    await assert.rejects(f.request('view', { messageIds: [incoming.id] }), generation)
    assert.deepEqual(f.seen, [])
    assert.deepEqual(f.sends, [])
  },
)

test(
  'a committed decision drives exactly one send, bound to the pair, account, room and unchanged reply target',
  limits,
  async (t) => {
    const dir = await directory(t)
    const f = fixture(t, {}, dir)
    await f.start()
    await f.request('messages')
    const preview = await f.draft({ replyTo: incoming.id })
    assert.equal(preview.text, text)
    assert.deepEqual(preview.replyTo, incoming)
    assert.deepEqual(preview.account, account)
    assert.deepEqual(preview.room, (await f.list()).rooms[0])
    assert.equal(f.sends.length, 0)
    const other = { ...owner, session: 'other-pair' }
    await f.list(other)
    await assert.rejects(f.decide(preview.revision, true, other), generation)
    await assert.rejects(
      f.request('decide', { revision: preview.revision, approve: true, text: 'altered' }),
    )
    const approved = { revision: preview.revision, approve: true }
    await assert.rejects(f.request('decide', { ...approved, roomId: '-900' }), generation)
    await assert.rejects(f.request('decide', { ...approved, accountId: '91' }), generation)
    const observed: string[] = []
    const audit = new DatabaseSync(join(dir, 'permissions.sqlite'), { readOnly: true })
    t.after(() => audit.close())
    f.scribe.subscribe(({ type }) => {
      if (type === 'send.approved' || type === 'send.claimed') {
        const row = audit.prepare('SELECT status FROM sends').get()
        observed.push(type + ' ' + row?.status + ' ' + f.sends.length)
      }
    })
    const results = await Promise.allSettled([
      f.decide(preview.revision),
      f.decide(preview.revision),
    ])
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
    assert.deepEqual(observed, ['send.approved approved 0', 'send.claimed sending 0'])
    assert.deepEqual(f.sends, [[info.id, text, incoming.id]])
    assert.deepEqual(
      f.events.map((e) => e.type),
      ['room.approved', 'send.requested', 'send.approved', 'send.claimed', 'send.sent'],
    )
    await assert.rejects(f.decide(preview.revision), generation)
    assert.ok(
      f.events.every(
        (event) => Object.keys(event).length === 3 && /^[a-f0-9]{64}$/.test(event.key),
      ),
    )
    assert.doesNotMatch(
      JSON.stringify(f.events),
      /Personal incoming|Exact text|Confidential|paired-owner/,
    )
    const file = join(dir, 'permissions.sqlite')
    assert.equal((await stat(file)).mode & 0o077, 0)
    assert.doesNotMatch(
      (await readFile(file)).toString(),
      /Local owner|Confidential|Exact text|Personal incoming|paired-owner|Hi there/,
    )
  },
)

test(
  'deny, edit, expiry, edited target and revoke then re-approve each invalidate earlier previews',
  limits,
  async (t) => {
    const f = fixture(t)
    await f.start()
    const denied = await f.draft()
    assert.deepEqual(await f.decide(denied.revision, false), { status: 'denied' })
    await assert.rejects(f.decide(denied.revision), generation)
    const old = await f.draft()
    const replacement = await f.draft({ text: 'A different text' })
    await assert.rejects(f.decide(old.revision), generation)
    f.advance()
    await assert.rejects(f.decide(replacement.revision), generation)
    await f.request('messages')
    const reply = await f.draft({ replyTo: '72' })
    f.messages[0] = { ...incoming, text: 'Changed' }
    await assert.rejects(f.decide(reply.revision), generation)
    const revoked = await f.draft()
    await f.access(false)
    await f.access()
    await assert.rejects(f.decide(revoked.revision), generation)
    await assert.rejects(f.draft({ replyTo: '72' }), generation)
    for (const value of ['', '   ', 'x'.repeat(4097), 'bad\u0000input', '\uD800'])
      await assert.rejects(f.draft({ text: value }))
    assert.equal(f.sends.length, 0)
  },
)

test(
  'a stale asynchronous read or preview cannot return after invalidation or replace a newer decision',
  limits,
  async (t) => {
    const f = fixture(t)
    await f.start()
    await f.request('messages')
    const pending = Promise.withResolvers<Message>()
    const waiting = Promise.withResolvers<void>()
    f.client.message = () => {
      waiting.resolve()
      return pending.promise
    }
    const old = f.draft({ replyTo: '72' })
    await waiting.promise
    const current = await f.draft({ text: 'Updated' })
    pending.resolve(incoming)
    await assert.rejects(old, generation)
    assert.deepEqual(await f.decide(current.revision, false), { status: 'denied' })
    const delayed = Promise.withResolvers<{ messages: Message[] }>()
    const entered = Promise.withResolvers<void>()
    f.client.history = () => {
      entered.resolve()
      return delayed.promise
    }
    const reading = f.request('messages')
    await entered.promise
    await f.access(false)
    await f.access()
    delayed.resolve({ messages: [incoming] })
    await assert.rejects(reading, generation)
    assert.deepEqual(f.sends, [])
  },
)

test(
  'a switched account or invalidated pair cannot reuse an approval, even during the durable claim',
  limits,
  async (t) => {
    const f = fixture(t)
    await f.start()
    const original = await f.draft()
    f.client.account = async () => ({ ...account, id: '800' })
    await assert.rejects(f.decide(original.revision), generation)
    assert.deepEqual((await f.list()).rooms, [{ ...info, approved: false }])
    f.client.account = async () => account
    await f.start()
    await assert.rejects(f.decide(original.revision), generation)
    const expired = await f.draft()
    let active = true
    f.scribe.subscribe(({ type }) => {
      if (type === 'send.claimed') active = false
    })
    await assert.rejects(f.decide(expired.revision, true, { ...owner, active: () => active }), {
      status: 401,
    })
    assert.equal(f.events.at(-1)?.type, 'send.failed')
    assert.equal(f.sends.length, 0)
    f.reset()
    assert.deepEqual((await f.list()).rooms, [{ ...info, approved: false }])
  },
)

test(
  'permissions persist on same-account restarts, unknown sends are never retried and hidden rooms can be revoked',
  limits,
  async (t) => {
    const dir = await directory(t)
    const first = fixture(
      t,
      {
        send: async () => {
          throw new Error('unexpected private failure')
        },
      },
      dir,
    )
    await first.start()
    const uncertain = await first.draft()
    assert.deepEqual(await first.decide(uncertain.revision), { status: 'unknown' })
    assert.equal(first.events.at(-1)?.type, 'send.unknown')
    const preview = await first.draft()
    await first.scribe.close()
    assert.equal(first.closed(), true)
    const next = fixture(t, {}, dir)
    assert.deepEqual((await next.list()).rooms, [preview.room])
    assert.deepEqual(await next.decide(uncertain.revision), { status: 'unknown' })
    await assert.rejects(next.decide(preview.revision), generation)
    assert.equal(next.sends.length, 0)
    next.client.rooms = async () => ({ rooms: [], more: false })
    await next.scribe.request(
      'POST /api/telegram/revoke-all',
      { accountId: account.id, confirm: true },
      owner,
    )
    assert.equal(next.events.at(-1)?.type, 'room.revoked')
    next.client.rooms = async () => ({ rooms: [info], more: false })
    assert.deepEqual((await next.list()).rooms, [{ ...info, approved: false }])
  },
)

async function listener(t: TestContext, scribe?: Scribe) {
  const dir = await directory(t)
  await writeFile(join(dir, 'index.html'), 'Scribe fixture')
  const store = new Store(':memory:')
  const agent = new Agent(
    store,
    {
      providers: () => [],
      generate: () => assert.fail('Scribe content must never reach a model'),
    },
    { connections: [], lookup: async () => assert.fail('No connectors') },
  )
  const sessions = new Sessions(store)
  const server = await listen(agent, { directory: dir, port: 0, ...(scribe ? { scribe } : {}) })
  t.after(async () => {
    await server.stop()
    await agent.close()
  })
  const cookie = () => sessions.pair(sessions.issue(), false).split(';')[0]!
  const call = (
    path: string,
    id: string,
    data?: object,
    origin = server.origin,
    method = data ? 'POST' : 'GET',
  ) =>
    fetch(server.origin + path, {
      method,
      headers: { cookie: id, origin, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(5000),
      ...(data ? { body: JSON.stringify(data) } : {}),
    })
  return { agent, store, cookie, call }
}

async function stream(response: Response) {
  assert.match(response.headers.get('cache-control') ?? '', /no-store/)
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  return async () => {
    while (!buffer.includes('\n\n')) {
      const next = await reader.read()
      if (next.done) return null
      buffer += next.value
    }
    const message = buffer.slice(0, buffer.indexOf('\n\n'))
    buffer = buffer.slice(message.length + 2)
    return message
  }
}

test(
  'paired same-origin routes expose only private, generic access and activity pulses, never workspace traffic',
  limits,
  async (t) => {
    const f = fixture(t)
    const { call, cookie, agent, store } = await listener(t, f.scribe)
    const device = cookie()
    const second = cookie()
    const path = '/api/telegram'
    const events = path + '/events'
    for (const route of [path, events]) {
      assert.equal((await call(route, '')).status, 401)
      assert.equal((await call(route, device, undefined, 'https://other.invalid')).status, 403)
    }
    assert.equal((await call(path + '/invoke', device, { _: 'getMe' })).status, 404)
    assert.equal((await call(path + '?limit=101', device)).status, 400)
    const state = await call(path + '?offset=100&limit=100', device)
    assert.equal(state.status, 200)
    assert.equal(state.headers.get('cache-control'), 'no-store')
    assert.equal(f.calls[0], 'list 100 100')
    const next = await stream(await call(events, device))
    const workspace = await stream(await call('/api/events', second))
    assert.equal(await next(), ': ready')
    assert.equal(await workspace(), 'event: revision\ndata: 0')
    f.activity(scope.accountId, scope.roomId)
    const access = async (approve: boolean) => {
      const response = await call(path + '/access', device, { ...scope, approve })
      assert.equal(response.status, 200)
      assert.equal(await next(), 'event: access\ndata: 1')
    }
    await access(true)
    f.activity(scope.accountId, '-301')
    f.activity(scope.accountId, scope.roomId)
    assert.equal(await next(), 'event: activity\ndata: 1')
    assert.deepEqual(f.seen, [])
    assert.deepEqual(f.calls, ['list 100 100'])
    assert.equal((await call(path + '/messages', device, scope)).status, 200)
    assert.deepEqual(f.seen, [])
    const preview = (await (await call(path + '/draft', device, { ...scope, text })).json()) as {
      revision: string
    }
    await call(path, second)
    assert.equal(
      (
        await call(path + '/decide', second, {
          ...scope,
          approve: true,
          revision: preview.revision,
        })
      ).status,
      409,
    )
    assert.equal(
      (
        await call(path + '/decide', device, {
          ...scope,
          approve: true,
          revision: preview.revision,
        })
      ).status,
      200,
    )
    assert.equal(f.sends.length, 1)
    assert.equal(store.revision, 0)
    assert.doesNotMatch(
      await (await call('/api/state', device)).text(),
      /Confidential room|Exact text|Personal incoming|Local owner/,
    )
    await agent.dispatch('unrelated', { type: 'task.create', title: 'Workspace task' }, 'web')
    assert.equal(await workspace(), 'event: revision\ndata: 1')
    await access(false)
    const again = await stream(await call(events, second))
    assert.equal(await again(), ': ready')
    f.activity(scope.accountId, scope.roomId)
    f.reset()
    assert.equal(await next(), 'event: access\ndata: 1')
    assert.equal(await again(), 'event: access\ndata: 1')
    await call('/api/session', device, undefined, undefined, 'DELETE')
    assert.equal(await next(), null)
    await call('/api/session', second, undefined, undefined, 'DELETE')
    assert.equal(await again(), null)
    assert.equal(await workspace(), null)
  },
)

test(
  'Scribe remains off until enabled and a missing or invalid private configuration never attempts login',
  limits,
  async (t) => {
    const root = await directory(t)
    const config = join(root, 'missing.json')
    const settings = { PITESER_TDLIB_CONFIG: config }
    assert.equal(await openScribe(settings, root), undefined)
    assert.equal(await openScribe({ ...settings, PITESER_TDLIB: '1' }, root), 'login')
    await writeFile(config, 'private invalid configuration', { mode: 0o600 })
    assert.equal(await openScribe({ ...settings, PITESER_TDLIB: '1' }, root), 'unavailable')
    const { call, cookie } = await listener(t)
    const paired = cookie()
    assert.deepEqual(await (await call('/api/telegram', paired)).json(), {
      status: 'off',
      rooms: [],
      more: false,
    })
    assert.equal((await call('/api/telegram/messages', paired, scope)).status, 503)
    assert.equal((await call('/api/telegram/events', paired)).status, 503)
  },
)

test(
  'a crash after claiming a send produces unknown, never a second dispatch',
  limits,
  async (t) => {
    const root = await directory(t)
    const f = fixture(t, {}, root)
    await f.start()
    const { revision } = await f.draft()
    const token = f.events.at(-1)!.key
    await f.scribe.close()
    const db = new DatabaseSync(join(root, 'permissions.sqlite'))
    db.prepare("UPDATE sends SET status='sending' WHERE token=?").run(token)
    db.close()
    const resumed = fixture(t, {}, root)
    await resumed.list()
    assert.deepEqual(await resumed.decide(revision), { status: 'unknown' })
    assert.equal(resumed.sends.length, 0)
    const audit = new DatabaseSync(join(root, 'permissions.sqlite'), { readOnly: true })
    assert.equal(
      audit.prepare('SELECT type FROM events ORDER BY revision DESC LIMIT 1').get()?.type,
      'send.unknown',
    )
    audit.close()
  },
)
