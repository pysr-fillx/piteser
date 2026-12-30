import assert from 'node:assert/strict'
import { recordDirectReply } from '@piteser/agent'
import { activityResult } from '@piteser/core/operations/activity'
import { intakeResult } from '@piteser/core/operations/intake'
import { workResult } from '@piteser/core/operations/work'
import { createChannelHandler, stableId } from '../../apps/bot/src/channels/handler.ts'
import { scenario } from '../harness.ts'

export default scenario('assessment', async (sim) => {
  const app = await sim.boot({ channels: { telegram: true, slack: true } })
  const account = ['private-account', 'owner'] as const
  const conversation = ['private-room', 'main'] as const
  let sequence = 0
  const send = (command: object, code = 200) =>
    app.send('/api/commands', { requestId: 'assess-' + ++sequence, command }, code)

  for (const source of ['telegram', 'slack'] as const) {
    const threadId = stableId(source, account, conversation)
    const work = { kind: 'thread', id: threadId } as const
    const deliveries = () => app.read('work', workResult, { lookup: work, replyOffset: 0 })
    const trace = (attempt: string) =>
      app.read('activity', activityResult, { work, stage: 'delivery', attempt })
    async function inspect(entry: string) {
      const result = await app.read('intake', intakeResult, { focus: { ...work, entry } })
      assert.equal(result.view, 'source')
      return result.detail
    }
    async function dm(deliveryId: string, outcome: 'unknown' | 'sent' | 'failed' = 'unknown') {
      const id = stableId(source, account, deliveryId)
      const reply = await createChannelHandler(app.agent)(
        { source, account, conversation, deliveryId, text: 'ask Private question ' + deliveryId },
        undefined,
        (observe) => {
          assert.ok(observe('sending'))
          assert.ok(observe(outcome))
        },
      )
      assert.ok(reply)
      const revision = app.store.revision
      if (outcome === 'unknown')
        assert.deepEqual((await inspect(id))?.assignment?.delivery?.check, {
          ...work,
          entry: id,
          revision,
        })
      return {
        type: 'delivery.assess',
        source,
        threadId,
        id,
        revision,
        observation: 'found',
      } as const
    }
    const first = await dm('first')
    await sim.advance(1)
    const next = await dm('second')
    const original = app.store.read('directReply', first.id)!
    assert.equal((await deliveries()).items[0]?.delivery?.check?.revision, next.revision)
    const before = app.store.revision
    await assert.rejects(app.agent.dispatch('dm', first, source, 'paired'), { status: 403 })
    await assert.rejects(app.agent.dispatch('no-session', first, 'web'), { status: 403 })
    await assert.rejects(
      app.agent.dispatch('inactive', first, 'web', 'paired', () => false),
      { status: 403 },
    )
    const revoked = await app.pair()
    const ended = await fetch(app.origin + '/api/session', {
      method: 'DELETE',
      headers: { connection: 'close', origin: app.origin, cookie: revoked.cookie },
    })
    assert.equal(ended.status, 200)
    await ended.text()
    await revoked.send('/api/commands', { requestId: 'revoked', command: first }, 401)
    await send({ ...first, text: 'Private reply' }, 400)
    await send({ ...first, threadId: 'raw-destination' }, 400)
    await send({ ...first, observation: 'sent' }, 400)
    await send({ ...first, source: source === 'slack' ? 'telegram' : 'slack' }, 409)
    await send({ ...first, threadId: next.id }, 409)
    await send({ ...first, revision: next.revision }, 409)
    await send({ ...first, id: next.id }, 409)
    assert.equal(app.store.revision, before)
    assert.equal(app.store.read('directAssessment', first.id), undefined)

    // Reject a write after the event insert. Both the receipt and the
    // request key must survive rollback in their original state.
    app.store.db.exec(`
      CREATE TEMP TRIGGER reject_check BEFORE INSERT ON entities
      WHEN NEW.kind='directAssessment' BEGIN SELECT RAISE(ABORT,'scripted failure'); END
    `)
    const retryKey = 'rollback-' + source
    try {
      await app.send('/api/commands', { requestId: retryKey, command: first }, 500)
    } finally {
      app.store.db.exec('DROP TRIGGER reject_check')
    }
    assert.equal(app.store.revision, before)
    assert.equal(app.store.has('web:' + retryKey), false)
    sim.step('Rejected stale, mismatched, revoked and interrupted checks', source)

    await sim.advance(10)
    const other = await app.pair()
    const results = await Promise.all(
      [app, other].map(async (client, i) => {
        const response = await fetch(app.origin + '/api/commands', {
          method: 'POST',
          headers: {
            origin: app.origin,
            cookie: client.cookie,
            connection: 'close',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ requestId: i ? 'race-' + source : retryKey, command: first }),
        })
        await response.text()
        return response.status
      }),
    )
    assert.deepEqual(
      results.sort((a, b) => a - b),
      [200, 409],
    )
    assert.equal(app.store.revision, before + 1)
    const recorded = { observation: 'found', at: sim.now(), revision: app.store.revision }
    await send({ ...first, observation: 'absent' }, 409)
    assert.deepEqual(app.store.read('directReply', first.id), original)
    assert.equal(recordDirectReply(app.store, original, 'sent'), false)
    assert.equal(recordDirectReply(app.store, original, 'sending'), false)
    await app.restart()
    assert.deepEqual(app.store.read('directReply', first.id), original)
    const checked = await inspect(first.id)
    assert.equal(checked?.item.status, 'unknown')
    const delivery = checked.assignment?.delivery
    assert.deepEqual(delivery?.assessment, recorded)
    assert.equal(delivery.check, undefined)
    assert.deepEqual([delivery.unknown, delivery.closed, delivery.sent], [0, 1, 0])
    const page = await deliveries()
    assert.equal(page.replies?.total, 1)
    assert.equal(page.replies.rows[0]?.revision, next.revision)
    assert.equal(page.items[0]?.status, 'blocked')
    assert.deepEqual(
      [page.replies.counts.unknown, page.replies.counts.closed, page.replies.counts.sent],
      [1, 1, 0],
    )
    const evidence = await trace(first.id)
    assert.deepEqual(
      evidence.entries.map((row) => row.type),
      ['delivery.assessed', 'delivery.unknown', 'delivery.sending'],
    )
    assert.equal(evidence.entries[0]?.observation, 'found')
    assert.equal(evidence.entries[1]?.revision, first.revision)
    assert.deepEqual(evidence.selected?.delivery?.assessment, recorded)
    for (const row of evidence.entries) assert.deepEqual(row.intake, { ...work, entry: first.id })
    assert.doesNotMatch(
      JSON.stringify([evidence, app.store.list('directAssessment')]),
      /private-room|private-account|Private question|Saved response/,
    )
    sim.step('Two paired devices closed one unknown without sending or rewriting it', source)

    await send({ ...next, observation: 'absent' })
    await app.restart()
    const closed = await deliveries()
    assert.equal(closed.replies?.total, 0)
    assert.equal(closed.items[0]?.delivery?.check, undefined)
    assert.equal(closed.items[0]?.status, 'completed')
    assert.match(closed.items[0].detail, /Checked by owner/)
    assert.deepEqual([closed.replies.counts.closed, closed.replies.counts.sent], [2, 0])
    assert.equal((await trace(next.id)).entries[0]?.observation, 'absent')
    assert.equal((await inspect(next.id))?.assignment?.delivery?.assessment?.observation, 'absent')
    assert.equal(app.store.read('directReply', next.id)?.status, 'unknown')
    await send(await dm('accepted', 'sent'), 409)
    await send(await dm('rejected', 'failed'), 409)
    await send({ type: 'thread.delete', id: threadId })
    assert.equal(app.store.read('directAssessment', first.id), undefined)
    assert.equal(app.store.read('directAssessment', next.id), undefined)
    await send(first, 409)
    const fresh = await dm('new-lifetime')
    await app.restart()
    assert.deepEqual((await trace(first.id)).entries, [])
    assert.equal(await inspect(first.id), null)
    assert.equal((await deliveries()).items[0]?.delivery?.check?.revision, fresh.revision)
    await send(first, 409)
    assert.equal(recordDirectReply(app.store, original, 'sent'), false)
    assert.equal((await deliveries()).replies?.counts.closed, 0)
    sim.step('Only an independent owner observation closes a check and deletion removes it', source)
  }
})
