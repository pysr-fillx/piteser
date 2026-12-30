import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createTelegramChannel } from '@piteser/telegram'
import { EventStore } from '../../apps/bot/src/store.ts'
import { scenario } from '../harness.ts'

export default scenario('telegram', async (sim) => {
  const settings = { ownerId: 7, botToken: '8:fixture' }
  const update = (id: number, sender = 7) => ({
    update_id: id,
    message: {
      message_id: id + 100,
      text: 'ask ' + id,
      chat: { id: sender, type: 'private' },
      from: { id: sender, is_bot: false },
    },
  })
  const store = new EventStore(sim.directory)
  const offsets: number[] = []
  const calls: string[] = []
  let fail = true
  const reports: string[] = []
  const channel = createTelegramChannel(
    settings,
    (event) => {
      if (event.eventId === '12' && fail) {
        fail = false
        throw new Error('disk full')
      }
      const result = store.append(event)
      sim.step(result, event.eventId)
      return result
    },
    {
      report: (message) => reports.push(message),
      async fetchImpl(input, init) {
        const method = new URL(input instanceof Request ? input.url : input).pathname
          .split('/')
          .at(-1)!
        calls.push(method)
        if (method === 'getMe') return Response.json({ ok: true, result: { id: 8, is_bot: true } })
        assert.equal(method, 'getUpdates')
        if (typeof init?.body !== 'string') throw new Error('Expected a JSON body')
        const { offset } = JSON.parse(init.body)
        offsets.push(offset)
        sim.step('poll', offset)
        if (offsets.length === 1)
          return Response.json({ parameters: { retry_after: 3 } }, { status: 429 })
        if (offsets.length === 2)
          return Response.json({
            ok: true,
            result: [update(10), update(11, 9), update(12), update(13)],
          })
        if (offsets.length === 3)
          return Response.json({ ok: true, result: [update(12), update(13)] })
        return new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('shutdown')), {
            once: true,
          })
        })
      },
    },
  )
  try {
    await channel.start()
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
    assert.deepEqual(calls, ['getMe', 'getUpdates', 'getUpdates', 'getUpdates', 'getUpdates'])
    assert.equal(reports.length, 2)
    const db = new DatabaseSync(join(sim.directory, 'events.sqlite'), { readOnly: true })
    try {
      const events = db.prepare('SELECT * FROM events ORDER BY seq').all()
      assert.deepEqual(
        events.map((row) => row.event_id),
        ['10', '12', '13'],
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
