import { defaults } from '../packages/telegram/src/personal/rules.ts'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import {
  Scribe,
  ScribeError,
  type Message,
  type RoomInfo,
  type ScribeNotice,
  type TelegramClient,
} from '@piteser/telegram/personal'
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
  createdAt: 1,
}
const outgoing: Message = {
  id: '73',
  text: 'Hi there!',
  sender: 'You',
  outgoing: true,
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
    const result = await scribe.request('GET /api/telegram-personal', undefined, auth)
    assert.ok('rooms' in result)
    return result
  }
  const request = (operation: string, args: object = {}, auth = owner) =>
    scribe.request('POST /api/telegram-personal/' + operation, { ...scope, ...args }, auth)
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
  'discovery is metadata only, single-room grants gate history, visible receipts and activity',
  limits,
  async (t) => {
    const f = fixture(t)
    const other = { ...owner, session: 'second-pair' }
    const list = await f.list()
    assert.equal(list.status, 'ready')
    assert.deepEqual(list.rooms, [{ ...info, approved: false }])
    assert.deepEqual(f.calls, ['list 0 100'])
    assert.doesNotMatch(JSON.stringify(list), /Personal incoming|Hi there/)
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
    await f.list(other)
    await f.request('view', { messageIds: ['72'] })
    assert.deepEqual(f.seen, [[scope.roomId, '72']])
    await assert.rejects(f.request('view', { messageIds: ['73'] }, other), generation)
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
    assert.deepEqual(first, { ...info, approved: true, rules: defaults, accessVersion: initial })
    const preview = await f.draft()
    assert.deepEqual(preview.room, first)
    await f.request('messages')
    assert.deepEqual(await decision(false), { room: { ...info, approved: false } })
    const renewed = await version()
    assert.notEqual(renewed, initial)
    assert.deepEqual((await f.list()).rooms, [
      { ...info, approved: true, rules: defaults, accessVersion: renewed },
    ])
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
      'POST /api/telegram-personal/revoke-all',
      { accountId: account.id, confirm: true },
      owner,
    )
    assert.equal(next.events.at(-1)?.type, 'room.revoked')
    next.client.rooms = async () => ({ rooms: [info], more: false })
    assert.deepEqual((await next.list()).rooms, [{ ...info, approved: false }])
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

test('inbox reads only approved history and cannot authorize a message view or survive revocation', async (t) => {
  const f = fixture(t, {
    async rooms() {
      return { rooms: [info, { ...info, id: '777', name: 'Unapproved' }], more: false }
    },
  })
  const inbox = () => f.scribe.request('GET /api/telegram-personal/inbox', undefined, owner)
  assert.deepEqual(await inbox(), { entries: [], partial: false })
  await f.start()
  const result = await inbox()
  assert.ok('entries' in result)
  assert.equal(result.entries.length, 2)
  assert.equal(result.entries[0]?.text, incoming.text)
  assert.deepEqual(f.calls, ['history ' + scope.roomId])
  assert.deepEqual(f.seen, [])
  await assert.rejects(f.request('view', { messageIds: ['72'] }), { status: 403 })
  await f.access(false)
  assert.deepEqual(await inbox(), { entries: [], partial: false })
})

test('revoke and reapprove during an inbox read drops the stale result', async (t) => {
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const f = fixture(t, {
    async history() {
      started.resolve()
      await finish.promise
      return { messages: [incoming] }
    },
  })
  await f.start()
  const pending = f.scribe.request('GET /api/telegram-personal/inbox', undefined, owner)
  await started.promise
  await f.access(false)
  await f.access()
  finish.resolve()
  await assert.rejects(pending, generation)
})

test('agent context must still match the displayed text, even after history refreshes', async (t) => {
  const f = fixture(t)
  await f.start()
  f.messages[0] = { ...incoming, contextEligible: true }
  const grant = await f.access()
  assert.ok('room' in grant && grant.room.approved)
  const first = await f.request('messages')
  assert.ok('messages' in first)
  const contextVersion = first.messages[0]?.contextVersion
  assert.ok(contextVersion)
  assert.equal(first.messages[1]?.contextVersion, undefined)
  let ran = false
  const input = {
    accessVersion: grant.room.accessVersion,
    provider: 'cod',
    task: 'ask',
    prompt: 'Question',
    consent: true,
    messages: [{ id: incoming.id, contextVersion }],
  }
  const run = () =>
    f.scribe.request(
      'POST /api/telegram-personal/agent',
      { ...scope, ...input },
      {
        ...owner,
        agent: async () => {
          ran = true
          return 'Answer'
        },
      },
    )
  f.messages[0] = { ...incoming, contextEligible: true, text: 'An edit' }
  await assert.rejects(run(), generation)
  await f.request('messages')
  await assert.rejects(run(), generation)
  assert.equal(ran, false)
})
