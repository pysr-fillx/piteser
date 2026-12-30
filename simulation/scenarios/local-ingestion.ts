import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { messagesApi } from '../../apps/web/server/app.ts'
import { startTimers } from '../../apps/web/server/local.ts'
import { snapshot, type View } from '../../apps/web/contract.ts'
import { scenario } from '../harness.ts'

export default scenario('local-ingestion', async (sim) => {
  const origin = 'http://127.0.0.1:4173'
  let runner = startTimers(sim.directory)
  const app = messagesApi(sim.directory, null, () => runner.refresh())
  const headers = { origin, 'x-piteser': 'messages', 'content-type': 'application/json' }
  const id = 'b53749ed-a8c3-4137-a86b-000000000001'
  const manual = {
    source: 'manual',
    id,
    text: sim.choose(['Review progress', 'Check <@UBOT> &amp; release']),
  }
  const delaySeconds = sim.choose([5, 9, 18])
  const timer = { source: 'timer', id, text: 'Check release', delaySeconds }
  const cancelled = { ...timer, id: 'b53749ed-a8c3-4137-a86b-000000000002', delaySeconds: 3 }
  const later = {
    ...timer,
    id: 'b53749ed-a8c3-4137-a86b-000000000003',
    delaySeconds: delaySeconds + 2,
  }
  const url = origin + '/api/events'
  const post = async (body: object, status = 204) => {
    const r = await app.request(url, { method: 'POST', headers, body: JSON.stringify(body) })
    assert.equal(r.status, status)
    sim.step('submit', [body, r.status])
  }
  const read = async (source: View) => {
    const r = await app.request(origin + '/api/' + source, { headers })
    assert.equal(r.status, 200)
    const result = snapshot.parse(await r.json())
    sim.step(source, result)
    return result
  }
  try {
    assert.equal((await read('manual')).ready, false)
    await post({ ...manual, source: 'slack' }, 400)
    await post({ ...manual, source: 'telegram' }, 400)
    await post({ ...manual, source: 'all' }, 400)
    await post({ ...manual, text: ' ' }, 400)
    await post({ ...manual, channelId: 'C123' }, 400)
    await post({ ...timer, delaySeconds: -1 }, 400)
    const denied = await app.request(url, {
      method: 'POST',
      headers: { ...headers, origin: 'https://example.org' },
      body: JSON.stringify(manual),
    })
    assert.equal(denied.status, 403)
    assert.equal(existsSync(join(sim.directory, 'events.sqlite')), false)
    await post(manual)
    await post(manual)
    const feed = await read('manual')
    assert.equal(feed.messages.length, 1)
    assert.equal(feed.messages[0]?.text, manual.text)
    assert.equal(feed.messages[0]?.kind, 'manual')
    const start = sim.now()
    await post(timer)
    await post(cancelled)
    await post(later)
    await sim.advance(1000)
    await post(timer)
    const pending = await read('timer')
    assert.deepEqual(
      pending.timers.map((item) => item.id),
      [cancelled.id, timer.id, later.id],
    )
    assert.equal(pending.timers[1]?.dueAt, start + delaySeconds * 1000)
    assert.equal(pending.messages.length, 0)
    const all = await read('all')
    assert.deepEqual(all.timers, [])
    assert.deepEqual(all.messages, feed.messages)
    const cancel = await app.request(origin + '/api/timers/' + cancelled.id, {
      method: 'DELETE',
      headers,
    })
    assert.equal(cancel.status, 204)
    await sim.advance(delaySeconds * 1000 - 1001)
    assert.equal((await read('timer')).messages.length, 0)
    await sim.advance(1)
    const fired = await read('timer')
    assert.equal(fired.messages.length, 1)
    assert.equal(fired.messages[0]?.eventId, id)
    assert.equal(fired.messages[0]?.receivedAt, sim.now())
    assert.equal(fired.timers.length, 1)
    assert.deepEqual(
      (await read('all')).messages.map((m) => m.source),
      ['timer', 'manual'],
    )
    runner.stop()
    await sim.advance(3000)
    runner = startTimers(sim.directory)
    const caughtUp = await read('timer')
    assert.equal(caughtUp.messages[0]?.occurredAt, sim.now() - 1000)
    assert.equal(caughtUp.messages[0]?.receivedAt, sim.now())
    await post(timer)
    await sim.advance(30000)
    const final = await read('timer')
    assert.deepEqual(
      final.messages.map((m) => m.eventId),
      [later.id, id],
    )
    assert.deepEqual(final.timers, [])
    assert.deepEqual((await read('slack')).messages, [])
    assert.deepEqual((await read('telegram')).messages, [])
    assert.equal((await read('manual')).messages.length, 1)
  } finally {
    runner.stop()
  }
})
