import assert from 'node:assert/strict'
import type { SlackIntent } from '@piteser/core'
import { activityResult } from '@piteser/core/operations/activity'
import { scenario } from '../harness.ts'

type Result = SlackIntent | 'provider-error'

export default scenario('classification-recovery', async (sim) => {
  let sends = 0
  const calls: string[] = []
  const replies: Promise<Result>[] = []
  const account = { teamId: 'TTEAM', appId: 'AAPP', ownerId: 'UOWNER' }
  const app = await sim.boot({
    autoBoard: true,
    decisions: true,
    slack: {
      ...account,
      async send() {
        sends++
        return 'sent'
      },
    },
    models: {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['local'], defaultModel: 'local' },
      ],
      async *generate(input, _signal, usage) {
        const result = replies[calls.length]!
        calls.push(input.runId)
        const intent = await result
        usage?.({ input: 9, output: 2, total: 11 })
        if (intent === 'provider-error') throw new Error('PRIVATE provider error')
        yield JSON.stringify({ intent })
      },
    },
  })
  let sequence = 0
  async function allow(enabled: boolean) {
    await app.agent.dispatch(
      'workspace-' + ++sequence,
      { type: 'slack.workspace', enabled, expected: app.agent.snapshot().slackWorkspaceVersion! },
      'web',
      'paired',
    )
  }
  await allow(true)
  await sim.advance(1000)

  async function admit() {
    const gate = Promise.withResolvers<Result>()
    const n = replies.push(gate.promise)
    const ts = Math.floor(sim.now() / 1000) + '.' + String(n).padStart(6, '0')
    await app.agent.slackInbox.receive({
      teamId: account.teamId,
      appId: account.appId,
      channelId: 'CREPORT',
      threadTs: ts,
      messageTs: ts,
      eventId: 'E' + n,
      sender: 'human',
      senderId: 'UASK',
      text: 'Check the PRIVATE report ' + n,
    })
    await sim.advance(0)
    const id = app.store.list('slackRequest').find((r) => r.messageTs === ts)!.id
    const request = () => app.store.read('slackRequest', id)!
    function fault(review = true) {
      assert.match(id, /^message:[a-f0-9]{64}$/)
      app.store.db.exec(`CREATE TEMP TRIGGER unavailable AFTER INSERT ON events
        WHEN NEW.entity='${id}' AND NEW.type IN ('slack.classification_finished'${review ? ",'slack.review_requested'" : ''})
        BEGIN SELECT RAISE(ABORT,'offline'); END`)
    }
    async function finish(intent: Result) {
      await sim.advance(125)
      const finished = sim.now()
      gate.resolve(intent)
      await sim.advance(0)
      return async () => {
        assert.equal(request().deciding, false)
        const attempt = app.store.read('slackClassification', id)!
        assert.equal(attempt.runId, calls[n - 1])
        const failed = intent === 'provider-error'
        assert.equal(attempt.call.status, failed ? 'failed' : 'completed')
        assert.deepEqual(attempt.call.routing, failed ? { fallback: intent } : { intent })
        assert.equal(attempt.call.finishedAt, finished)
        const trace = await app.read('activity', activityResult, { work: { kind: 'slack', id } })
        assert.equal(trace.summary.calls, 1)
        assert.equal(trace.summary.tokens, 11)
        assert.equal(trace.summary.runs, 0)
        assert.deepEqual(
          trace.entries.find((entry) => entry.classification)?.classification,
          attempt.call,
        )
        assert.equal(
          app.store.db
            .prepare(
              "SELECT count(*) AS n FROM events WHERE entity=? AND type='slack.classification_finished'",
            )
            .get(id)?.n,
          1,
        )
      }
    }
    return { id, request, fault, finish }
  }

  const first = await admit()
  first.fault(false)
  const checkFirst = await first.finish('review')
  assert.equal(first.request().deciding, false)
  app.store.db.exec('DROP TRIGGER unavailable')
  await sim.advance(5000)
  await checkFirst()
  sim.step('A rejected terminal write is repaired with the original verdict, usage and finish time')

  const blocked = await admit()
  const queued = await admit()
  assert.equal(calls.length, 2)
  blocked.fault()
  const checkBlocked = await blocked.finish('connection')
  assert.equal(blocked.request().deciding, true)
  assert.equal(calls.length, 3)
  const checkQueued = await queued.finish('review')
  await checkQueued()
  await allow(false)
  await allow(true)
  await sim.advance(5000)
  app.store.db.exec('DROP TRIGGER unavailable')
  await sim.advance(5000)
  await checkBlocked()
  assert.equal(blocked.request().status, 'pending')
  assert.equal(sends, 0)
  sim.step(
    'A failed fallback leaves the queue usable and a new grant cannot authorize a delayed answer',
  )

  const dismissed = await admit()
  dismissed.fault()
  const checkDismissed = await dismissed.finish('investigate')
  await app.agent.dispatch(
    'dismiss',
    { type: 'slack.dismiss', id: dismissed.id, version: 1 },
    'web',
    'paired',
  )
  app.store.db.exec('DROP TRIGGER unavailable')
  await sim.advance(5000)
  await checkDismissed()
  assert.equal(dismissed.request().status, 'dismissed')
  sim.step('A delayed review cannot overwrite an owner dismissal')

  const offline = await admit()
  app.store.db.exec('PRAGMA query_only=ON')
  const checkOffline = await offline.finish('provider-error')
  await sim.advance(5000)
  app.store.db.exec('PRAGMA query_only=OFF')
  await sim.advance(5000)
  await checkOffline()
  sim.step('When the entire database rejects writes, the original receipt survives in memory')

  const restart = await admit()
  restart.fault()
  const checkRestart = await restart.finish('investigate')
  const rows = app.store.db.prepare('SELECT data FROM pending_classifications').all()
  assert.equal(rows.length, 1)
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|UASK|UOWNER|CREPORT|grant/)
  // Keep the fault active through close. A fresh SQLite connection has no
  // temporary trigger and must reconcile without restarting the provider.
  await app.restart({ decisions: false })
  await checkRestart()
  assert.deepEqual(app.store.db.prepare('SELECT data FROM pending_classifications').all(), [])
  await app.restart({ decisions: true })
  await sim.advance(600000)
  for (const check of [
    checkFirst,
    checkBlocked,
    checkQueued,
    checkDismissed,
    checkOffline,
    checkRestart,
  ])
    await check()
  assert.equal(calls.length, 6)
  assert.equal(sends, 0)
  assert.deepEqual(app.store.list('discussion'), [])
  assert.deepEqual(app.store.list('slackWork'), [])
  sim.step(
    'Restarts preserve each terminal result once, without replay, Board work or Slack delivery',
  )
})
