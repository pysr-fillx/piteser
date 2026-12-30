import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createIngestor } from '@piteser/core'
import { receiver } from '@piteser/slack'
import { EventStore } from '../../apps/bot/src/store.ts'
import { messagesApi } from '../../apps/web/server/app.ts'
import { snapshot } from '../../apps/web/contract.ts'
import { identity, message, mention } from '../../demo/fixture.ts'
import { scenario } from '../harness.ts'

export default scenario('messages', async (sim) => {
  const app = messagesApi(sim.directory)
  const origin = 'http://127.0.0.1:4173'
  const url = origin + '/api/slack'
  const headers = { 'x-piteser': 'messages' }
  async function read(search = '', feed = 'slack') {
    const response = await app.request(origin + '/api/' + feed + search, { headers })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const payload = await response.json()
    assert.doesNotMatch(JSON.stringify(payload), /"raw":|never-export/)
    const result = snapshot.parse(payload)
    sim.step('snapshot', result)
    return result
  }
  const all = (search = '') => read(search, 'all')
  assert.equal((await read()).ready, false)
  assert.equal((await all()).ready, false)
  assert.equal(existsSync(join(sim.directory, 'events.sqlite')), false)
  const store = new EventStore(sim.directory)
  try {
    const sink = createIngestor(store.append)
    const receive = receiver(identity, sink.ingest)
    let acks = 0
    const deliver = async (body: unknown) =>
      receive({
        type: 'events_api',
        body,
        async ack() {
          acks++
        },
      })
    const accepted = message(
      {
        text: 'Launch % review',
        blocks: [{ type: 'section', block_id: 'never-export' }],
        files: [
          {
            id: 'F1',
            user: 'UOWNER',
            mode: 'hosted',
            name: 'Brief.pdf',
            url_private: 'never-export',
          },
        ],
      },
      { token: 'never-export' },
    )
    await deliver(accepted)
    await deliver(accepted)
    await deliver(message({ user: 'UOTHER' }, { event_id: 'foreign' }))
    await deliver({})
    const dm = (await read()).messages[0]!
    assert.deepEqual(dm.attachments, [{ ref: 'F1', name: 'Brief.pdf' }])
    store.append({ ...dm, source: 'telegram', attachments: [], text: 'Telegram review' })
    await sim.advance(sim.choose([50, 300, 1000]))
    await deliver(mention)
    const live = await read()
    assert.equal(acks, 5)
    assert.deepEqual(
      live.messages.map((m) => m.kind),
      ['mention', 'dm'],
    )
    assert.ok(!JSON.stringify(live).includes('never-export'))
    store.appendLocal('manual', 'Ev1', 'Manual review')
    store.appendLocal('timer', 'Ev1', 'Timer check')
    const combined = await all()
    assert.deepEqual(
      combined.messages.map((m) => m.source),
      ['timer', 'manual', 'slack', 'telegram', 'slack'],
    )
    assert.ok(!JSON.stringify(combined).includes('never-export'))
    assert.deepEqual(
      (await all('?q=review')).messages.map((m) => m.source),
      ['manual', 'telegram', 'slack'],
    )
    assert.equal((await all('?kind=files&q=brief')).messages[0]?.seq, dm.seq)
    assert.equal((await all('?kind=manual')).messages.length, 1)
    assert.equal((await all('?kind=timer')).messages.length, 1)
    assert.equal((await all('?kind=dm')).messages.length, 2)
    assert.equal((await read('?q=%25')).messages.length, 1)
    assert.equal((await read('?kind=files&q=brief')).messages[0]?.seq, dm.seq)
    assert.equal((await read('?kind=mention')).messages.length, 1)
    await sim.advance(3600001)
    assert.equal((await read('?range=1h')).messages.length, 0)
    assert.equal((await all('?range=1h')).messages.length, 0)
    for (let i = 0; i < 31; i++)
      await deliver(message({ text: 'New ' + i }, { event_id: 'batch' + i }))
    const first = await read('')
    assert.equal(first.messages.length, 30)
    const page = await all()
    assert.equal(page.messages.length, 30)
    await deliver(message({ text: 'After cursor' }, { event_id: 'late' }))
    const older = await all('?before=' + page.next)
    assert.equal(older.messages[0]?.eventId, 'batch0')
    assert.deepEqual(older.messages.slice(1), combined.messages)
    assert.equal(older.next, null)
    const rest = await read('?before=' + first.next)
    assert.deepEqual(
      rest.messages.map((m) => m.eventId),
      ['batch0', 'Ev2', 'Ev1'],
    )
    assert.equal(rest.next, null)
    assert.equal((await app.request(url)).status, 403)
    assert.equal((await app.request('http://example.org/api/slack', { headers })).status, 403)
    assert.equal(
      (await app.request(url, { headers: { ...headers, origin: 'https://example.org' } })).status,
      403,
    )
    assert.equal(
      (await app.request(url, { headers: { ...headers, origin }, method: 'POST' })).status,
      404,
    )
    assert.equal((await app.request(url + '?before=-2', { headers })).status, 400)
  } finally {
    store.close()
  }
  writeFileSync(join(sim.directory, 'events.sqlite'), 'unreadable journal')
  assert.equal((await app.request(url, { headers })).status, 503)
})
