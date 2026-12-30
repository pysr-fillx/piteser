import assert from 'node:assert/strict'
import { createIngestor } from '@piteser/core'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createTelegramConnector } from '@piteser/telegram'
import { EventStore } from '../../apps/bot/src/store.ts'
import { settings, telegramApi, update } from '../../demo/telegram.ts'
import { scenario } from '../harness.ts'

export default scenario('telegram', async (sim) => {
  const message = (id: number) => update(id, { text: 'ask ' + id })
  const unrelated = update(11, { text: 'private', from: { id: 9, is_bot: false } })
  const store = new EventStore(sim.directory)
  let fail = true
  const reports: string[] = []
  const sink = createIngestor((event) => {
    if (event.eventId === '12' && fail) {
      fail = false
      throw new Error('disk full')
    }
    const result = store.append(event)
    sim.step(result, event.eventId)
    return result
  })
  const { fetchImpl, offsets, calls } = telegramApi((offset, attempt) => {
    sim.step('poll', offset)
    if (attempt === 1) return Response.json({ parameters: { retry_after: 3 } }, { status: 429 })
    if (attempt === 2)
      return Response.json({
        ok: true,
        result: [message(13), unrelated, message(12), message(10)],
      })
    if (attempt === 3) return Response.json({ ok: true, result: [message(12), message(13)] })
    if (attempt === 4) return Response.json({ ok: true, result: [message(16), { message: {} }] })
    if (attempt === 5)
      return Response.json({ ok: true, result: [message(16), update(15, { message_id: null })] })
  })
  const channel = createTelegramConnector(settings, {
    fetchImpl,
    report: (message) => reports.push(message),
  })
  try {
    await channel.start(sink.ingest)
    await sim.advance(0)
    assert.deepEqual(offsets, [0])
    await sim.advance(1000)
    await sim.advance(1999)
    assert.deepEqual(offsets, [0])
    await sim.advance(1)
    assert.deepEqual(offsets, [0, 0])
    await sim.advance(2000)
    // 10 committed, 11 was ignored, and 12 must be stored before 13.
    assert.deepEqual(offsets, [0, 0, 12, 14])
    // No confirmation without a reliable update ID. A bad message with a
    // known ID can then be skipped without losing the later delivery.
    assert.deepEqual(sink.counts, { stored: 3, duplicate: 0, ignored: 1, invalid: 1 })
    await sim.advance(1000)
    assert.deepEqual(offsets, [0, 0, 12, 14, 14, 17])
    assert.deepEqual(calls, ['getMe', ...Array<string>(6).fill('getUpdates')])
    assert.equal(reports.length, 3)
    assert.deepEqual(sink.counts, { stored: 4, duplicate: 0, ignored: 1, invalid: 2 })
    sim.step('outcomes', sink.counts)
    const db = new DatabaseSync(join(sim.directory, 'events.sqlite'), { readOnly: true })
    try {
      const events = db.prepare('SELECT * FROM events ORDER BY seq').all()
      assert.deepEqual(
        events.map((row) => row.event_id),
        ['10', '12', '13', '16'],
      )
      sim.step('stored', events)
    } finally {
      db.close()
    }
  } finally {
    await channel.stop()
    store.close()
  }
})
