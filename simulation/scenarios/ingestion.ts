import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import * as fc from 'fast-check'
import { createIngestor } from '@piteser/core'
import { receiver } from '@piteser/slack'
import { createTelegramConnector } from '@piteser/telegram'
import { EventStore } from '../../apps/bot/src/store.ts'
import { snapshot } from '../../apps/web/contract.ts'
import { messagesApi } from '../../apps/web/server/app.ts'
import { identity, message } from '../../demo/fixture.ts'
import { settings, telegramApi, update } from '../../demo/telegram.ts'
import { scenario } from '../harness.ts'

const metadata = fc.record(
  { name: fc.constant('notes.txt'), type: fc.constant('text/plain'), size: fc.nat(100000) },
  { requiredKeys: [] },
)

// Both providers receive the same IDs and attachments in different wire formats.
// The expected rows come directly from the generated files, independent of either router.
const schedule = fc.array(metadata, { minLength: 2, maxLength: 8 }).chain((files) => {
  const ids = files.map((_, i) => i + 1)
  return fc.record({
    files: fc.constant(files),
    order: fc.shuffledSubarray(ids, { minLength: ids.length }),
    replay: fc.subarray(ids, { minLength: 1 }),
    failAt: fc.constantFrom(...ids),
    disconnects: fc.integer({ min: 1, max: 3 }),
  })
})

export default scenario('ingestion', async (sim) => {
  let example = 0
  await fc.assert(
    fc.asyncProperty(schedule, async (plan) => {
      const { files, order, replay, failAt, disconnects } = plan
      sim.step('schedule', plan)
      const directory = join(sim.directory, String(example++))
      const store = new EventStore(directory)
      const db = new DatabaseSync(join(directory, 'events.sqlite'), { readOnly: true })
      const slack = createIngestor(store.append)
      const reports: string[] = []
      const report = (message: string) => reports.push(message)
      const receive = receiver(identity, slack.ingest, report)
      let fail = true
      const telegram = createIngestor((event) => {
        if (fail && Number(event.eventId) === failAt) {
          fail = false
          throw new Error('temporary write failure')
        }
        return store.append(event)
      })
      const deliveries = [...order, ...replay]
      const batch = deliveries.map((id) => {
        const { name, type, size } = files[id - 1]!
        return update(id, {
          document: { file_id: 'F' + id, file_name: name, mime_type: type, file_size: size },
        })
      })
      const { fetchImpl, offsets, calls } = telegramApi((offset, attempt) => {
        if (attempt <= disconnects) throw new Error('disconnected')
        if (attempt <= disconnects + 2)
          return Response.json({
            ok: true,
            result: batch.filter((item) => item.update_id >= offset),
          })
      })
      const connector = createTelegramConnector(settings, { fetchImpl, report })
      try {
        const acks: number[] = []
        for (const [index, id] of deliveries.entries()) {
          const { name, type, size } = files[id - 1]!
          const file = { id: 'F' + id, mode: 'hosted', user: 'UOWNER', name, mimetype: type, size }
          await receive({
            type: 'events_api',
            body: message({ text: '', files: [file] }, { event_id: String(id) }),
            async ack() {
              if (index < order.length && replay.includes(id))
                throw new Error('lost acknowledgment')
              acks.push(id)
            },
          })
        }
        assert.deepEqual(acks, [...order.filter((id) => !replay.includes(id)), ...replay])
        await connector.start(telegram.ingest)
        await sim.advance(0)
        for (let i = 0; i < disconnects; i++) await sim.advance(1000 * 2 ** i)
        const initial = Array<number>(disconnects + 1).fill(0)
        assert.deepEqual(offsets, initial)
        assert.equal(telegram.counts.stored, failAt - 1)
        await sim.advance(1000 * 2 ** disconnects)
        assert.deepEqual(offsets, [...initial, failAt === 1 ? 0 : failAt, files.length + 1])
        assert.deepEqual(calls, ['getMe', ...offsets.map(() => 'getUpdates')])
        assert.equal(reports.length, replay.length + disconnects + 1)
        const counts = { stored: files.length, duplicate: replay.length, ignored: 0, invalid: 0 }
        assert.deepEqual(slack.counts, counts)
        assert.deepEqual(telegram.counts, counts)
        const rows = db.prepare(
          'SELECT event_id, attachments FROM events WHERE source = ? ORDER BY CAST(event_id AS INTEGER)',
        )
        const expected = files.map((file, i) => [String(i + 1), [{ ref: 'F' + (i + 1), ...file }]])
        for (const source of ['slack', 'telegram']) {
          const stored = rows
            .all(source)
            .map((row) => [row.event_id, JSON.parse(String(row.attachments))])
          assert.deepEqual(stored, expected)
          sim.step(source, stored)
        }
        // Both providers reused the same IDs. Only Slack's first successful
        // deliveries should appear in the message log, newest receipt first.
        const response = await messagesApi(directory).request('http://127.0.0.1/api/slack', {
          headers: { 'x-piteser': 'messages' },
        })
        const log = snapshot.parse(await response.json())
        const observed = log.messages.map((m) => [m.eventId, m.attachments])
        assert.deepEqual(
          observed,
          order.toReversed().map((id) => expected[id - 1]),
        )
        sim.step('Slack log', observed)
        sim.step('delivery', { offsets, acks, slack: slack.counts, telegram: telegram.counts })
      } finally {
        await connector.stop()
        db.close()
        store.close()
      }
    }),
    { seed: sim.seed, numRuns: 32 },
  )
})
