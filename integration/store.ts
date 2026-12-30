import assert from 'node:assert/strict'
import { createIngestor } from '@piteser/core'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { normalize, receiver } from '@piteser/slack'
import { normalize as telegram } from '@piteser/telegram'
import { EventStore } from '../apps/bot/src/store.ts'
import { request } from '../apps/web/contract.ts'
import { readEvents } from '../apps/web/server/read.ts'
import { identity, mention, message } from '../demo/fixture.ts'
import { update } from '../demo/telegram.ts'

test('delivery IDs are unique within a source and installation, with the original text immutable', () => {
  const store = new EventStore(':memory:')
  try {
    const first = normalize(message(), identity)
    assert.ok(typeof first === 'object')
    assert.equal(store.append(first), 'stored')
    assert.equal(store.append({ ...first, text: 'replaced' }), 'duplicate')
    assert.equal(store.append({ ...first, accountId: 'TSECOND:ASECOND' }), 'stored')
    assert.equal(store.append({ ...first, source: 'telegram' }), 'stored')
  } finally {
    store.close()
  }
})

async function journal(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-write-'))
  const store = new EventStore(directory)
  const db = new DatabaseSync(join(directory, 'events.sqlite'))
  t.after(async () => {
    db.close()
    store.close()
    await rm(directory, { recursive: true, force: true })
  })
  const read = (q = '', source = 'all', group?: string) =>
    readEvents(directory, request.parse({ source, q, group }), null).messages
  return { store, db, read, directory }
}

test('search and mentions use the latest sender profile only within its installation', async (t) => {
  const { store, read } = await journal(t)
  const original = normalize(message(), identity)
  assert.ok(typeof original === 'object')
  store.append(original)
  store.append({ ...original, accountId: 'TOTHER:ATEST' })
  const named = (event_id: string, name: string) => {
    const delivery = normalize(
      message(
        {
          user_profile: { display_name: '  Alex   Morgan ', name, email: 'excluded@example.org' },
        },
        { event_id },
      ),
      identity,
    )
    assert.ok(typeof delivery === 'object')
    return delivery
  }
  const old = named('EvOld', 'old_name')
  store.append(old)
  store.append(named('EvNew', 'alex'))
  assert.equal(store.append(old), 'duplicate')
  const bot = normalize(
    {
      ...mention,
      event: {
        ...mention.event,
        user: 'UREVIEW',
        bot_id: 'BREVIEW',
        bot_profile: { id: 'BREVIEW', name: 'Release bot' },
        text: '<@UBOT> ask <@UOWNER> and <@WOTHER>',
      },
    },
    { ...identity, botUsername: 'reviewer' },
  )
  assert.ok(typeof bot === 'object')
  store.append(bot)
  assert.equal(read('@OLD_NAME').length, 0)
  assert.equal(read('alex morgan').length, 3)
  assert.equal(read('@ALEX', 'slack', 'conversation').length, 1)
  assert.equal(read('UOWNER').length, 5)
  assert.equal(read().find((row) => row.accountId === 'TOTHER:ATEST')?.profiles, undefined)
  const person = { id: 'UOWNER', name: 'Alex Morgan', username: 'alex' }
  assert.deepEqual(read('@alex').at(-1)?.profiles, [person])
  const [result] = read('Release bot')
  assert.equal(result?.text, bot.text)
  assert.deepEqual(result?.profiles, [
    { id: 'BREVIEW', name: 'Release bot' },
    { id: 'UBOT', name: 'reviewer' },
    person,
  ])
  const custom = normalize(
    {
      ...mention,
      event_id: 'EvOverride',
      event: { ...mention.event, user: 'UREVIEW', bot_id: 'BREVIEW', username: 'Preview build' },
    },
    identity,
  )
  assert.ok(typeof custom === 'object')
  store.append(custom)
  assert.equal(read('Preview build').length, 1)
  assert.equal(read('Preview build')[0]?.senderLabel, 'Preview build')
  assert.deepEqual(
    read('Release bot').map((row) => row.senderLabel),
    ['Preview build', undefined],
  )
  const reference = normalize(message({ text: 'ask <@UREVIEW>' }, { event_id: 'EvRef' }), identity)
  assert.ok(typeof reference === 'object')
  store.append(reference)
  assert.ok(
    read('UREVIEW')[0]?.profiles?.some((p) => p.id === 'UREVIEW' && p.name === 'Release bot'),
  )
})

test('older journals remain readable before and after the writer upgrades them', async (t) => {
  const { store, db, read, directory } = await journal(t)
  const delivery = normalize(mention, identity)
  assert.ok(typeof delivery === 'object')
  store.append(delivery)
  db.exec(
    'DROP TABLE profiles; ALTER TABLE events DROP COLUMN sender_label; ALTER TABLE events DROP COLUMN entities; ALTER TABLE events DROP COLUMN raw',
  )
  const [row] = read('ping', 'slack', 'conversation')
  assert.equal(row?.text, delivery.text)
  assert.equal(row?.profiles, undefined)
  assert.equal(row?.entities, undefined)
  const writer = new EventStore(directory)
  try {
    assert.equal(writer.append(delivery), 'duplicate')
    assert.equal(writer.append({ ...delivery, eventId: 'EvNew' }), 'stored')
    writer.appendLocal('manual', 'manual', 'Local text')
    const [old, current, local] = db.prepare('SELECT raw FROM events ORDER BY seq').all()
    assert.equal(old?.raw, null)
    assert.deepEqual(JSON.parse(String(current?.raw)), mention)
    assert.equal(local?.raw, null)
    assert.ok(read().every((row) => !('raw' in row)))
  } finally {
    writer.close()
  }
})

test('Telegram names, formatting and text commit together and survive a replay', async (t) => {
  const { store, db, read } = await journal(t)
  const source = update(1, {
    text: '🚀 Launch',
    from: { id: 7, is_bot: false, first_name: 'Sam', username: 'samlee' },
    entities: [{ type: 'bold', offset: 3, length: 6 }],
    future_field: { announcement: 'private' },
  })
  const delivery = telegram(8, 7, source)
  assert.ok(typeof delivery === 'object')
  assert.deepEqual(delivery.raw, source)
  db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON profiles BEGIN SELECT RAISE(ABORT, 'failed write'); END",
  )
  assert.throws(() => store.append(delivery), /failed write/)
  assert.equal(read().length, 0)
  assert.equal(db.prepare('SELECT 1 FROM profiles').get(), undefined)
  db.exec('DROP TRIGGER fail')
  assert.equal(store.append(delivery), 'stored')
  assert.equal(store.append({ ...delivery, text: 'changed', entities: [], raw: {} }), 'duplicate')
  const stored = db.prepare('SELECT raw FROM events').get()
  assert.deepEqual(JSON.parse(String(stored?.raw)), source)
  const [row] = read('@samlee', 'telegram', 'conversation')
  assert.ok(row && !('raw' in row))
  assert.equal(row?.text, delivery.text)
  assert.deepEqual(row?.entities, [{ type: 'bold', offset: 3, length: 6 }])
})

test('a failed SQLite commit withholds the Slack acknowledgment until a retry succeeds', async (t) => {
  const { store, db } = await journal(t)
  db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'failed write'); END",
  )
  const reports: string[] = []
  let acks = 0
  const sink = createIngestor(store.append)
  const receive = receiver(identity, sink.ingest, (line: string) => reports.push(line))
  const deliver = (text: string) =>
    receive({
      type: 'events_api',
      body: message({ text }),
      async ack() {
        acks++
      },
    })
  await deliver('secret')
  assert.equal(acks, 0)
  assert.deepEqual(sink.counts, { stored: 0, duplicate: 0, ignored: 0, invalid: 0 })
  assert.equal(reports.length, 1)
  assert.doesNotMatch(reports[0]!, /secret|failed write/)
  db.exec('DROP TRIGGER fail')
  await deliver('original')
  await deliver('duplicate')
  assert.equal(acks, 2)
  assert.deepEqual(sink.counts, { stored: 1, duplicate: 1, ignored: 0, invalid: 0 })
  assert.deepEqual(
    db
      .prepare('SELECT text FROM events')
      .all()
      .map((row) => row.text),
    ['original'],
  )
  assert.deepEqual(
    JSON.parse(String(db.prepare('SELECT raw FROM events').get()?.raw)),
    message({ text: 'original' }),
  )
})
