import assert from 'node:assert/strict'
import { createIngestor } from '@piteser/core'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { receiver } from '@piteser/slack'
import { EventStore } from '../../apps/bot/src/store.ts'
import { identity, message, mention } from '../../demo/fixture.ts'
import { scenario } from '../harness.ts'

export default scenario('slack', async (sim) => {
  let store = new EventStore(sim.directory)
  const reader = new DatabaseSync(join(sim.directory, 'events.sqlite'), { readOnly: true })
  const rows = () => reader.prepare('SELECT * FROM events ORDER BY seq').all()
  let acks = 0
  let failed = true
  const reports: string[] = []
  const sink = createIngestor((event) => {
    if (failed) throw new Error('private write failure')
    const result = store.append(event)
    sim.step(result, event.eventId)
    return result
  })
  const receive = receiver(identity, sink.ingest, (report: string) => reports.push(report))
  const deliver = (body: unknown, lost = false) =>
    receive({
      type: 'events_api',
      body,
      async ack() {
        // A separate connection must see the commit at the moment of acknowledgement.
        sim.step('ack', rows())
        if (lost) throw new Error('private transport failure')
        acks++
      },
    })

  try {
    const dm = message({ text: sim.choose(['ping', 'run this task', 'ask hello']) })
    await deliver(dm)
    assert.equal(acks, 0)
    assert.equal(rows().length, 0)
    failed = false
    await sim.advance(1000)
    await deliver(dm, true)
    assert.equal(acks, 0)
    assert.equal(rows()[0]?.received_at, sim.now())
    store.close()
    store = new EventStore(sim.directory)
    await sim.advance(3000)
    await deliver(dm)
    await deliver(message({ user: 'UOTHER' }, { event_id: 'EvIgnored' }))
    await deliver(message({ ts: 'bad' }, { event_id: 'EvInvalid' }))
    await deliver(mention)
    await deliver(mention)
    assert.equal(acks, 5)
    assert.deepEqual(sink.counts, { stored: 2, duplicate: 2, ignored: 1, invalid: 1 })
    sim.step('outcomes', sink.counts)
    assert.equal(reports.length, 2)
    assert.ok(!reports.join('').includes('private'))
    const events = rows()
    assert.equal(events.length, 2)
    assert.equal(events[0]?.text, dm.event.text)
    assert.equal(events[0]?.received_at, sim.now() - 3000)
    assert.equal(events[1]?.text, mention.event.text)
    assert.equal(events[1]?.thread_id, mention.event.thread_ts)
    sim.step('after restart', events)
  } finally {
    reader.close()
    store.close()
  }
})
