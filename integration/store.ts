import assert from 'node:assert/strict'
import { createIngestor } from '@piteser/core'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { normalize, receiver } from '@piteser/slack'
import { EventStore } from '../apps/bot/src/store.ts'
import { identity, message } from '../demo/fixture.ts'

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

test('a failed SQLite commit withholds the Slack acknowledgment until a retry succeeds', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-write-'))
  const store = new EventStore(directory)
  const db = new DatabaseSync(join(directory, 'events.sqlite'))
  t.after(async () => {
    db.close()
    store.close()
    await rm(directory, { recursive: true, force: true })
  })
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
})
