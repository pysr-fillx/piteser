import assert from 'node:assert/strict'
import { activityResult } from '@piteser/core/operations/activity'
import { scenario } from '../harness.ts'

export default scenario('deadlines', async (sim) => {
  const account = { teamId: 'TTASKS', appId: 'AOPS', ownerId: 'UOWNER' }
  const started = Promise.withResolvers<AbortSignal>()
  const release = Promise.withResolvers<void>()
  const chat = Promise.withResolvers<AbortSignal>()
  let calls = 0
  const app = await sim.boot({
    autoBoard: true,
    decisions: true,
    slack: { ...account, send: () => assert.fail('A timeout cannot send a message') },
    models: {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate(input, signal, usage) {
        if (input.slackDecision) {
          if (++calls === 1) {
            started.resolve(signal)
            // A provider can ignore cancellation. Its late response must do nothing.
            await release.promise
            usage?.({ input: 10, output: 10, total: 20 })
            yield '{"intent":"investigate"}'
          } else yield '{"intent":"review"}'
          return
        }
        if (input.runId !== 'slow-chat') assert.fail('No Board should have started')
        chat.resolve(signal)
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        )
        signal.throwIfAborted()
      },
    },
  })
  const arrive = async (n: number) => {
    const ts = Math.floor(sim.now() / 1000) + '.' + String(n).padStart(6, '0')
    await app.agent.slackInbox.receive({
      teamId: account.teamId,
      appId: account.appId,
      channelId: 'CTEAM',
      threadTs: ts,
      messageTs: ts,
      eventId: 'E' + n,
      sender: 'human',
      senderId: 'UMAYA',
      text: 'Investigate the missing report ' + n,
    })
  }
  try {
    await arrive(1)
    const signal = await started.promise
    await arrive(2)
    await sim.advance(29999)
    assert.equal(signal.aborted, false)
    assert.equal(calls, 1)
    const active = await app.read('activity', activityResult, { stage: 'routing' })
    assert.equal(active.summary.calls, 1)
    assert.equal(
      active.entries.find((event) => event.classification)?.classification?.status,
      'running',
    )
    await sim.advance(1)
    assert.ok(signal.aborted)
    assert.equal(signal.reason.name, 'TimeoutError')
    assert.equal(calls, 2)
    const requests = app.store.list('slackRequest')
    assert.equal(requests.length, 2)
    assert.ok(requests.every((r) => !r.deciding && r.intent === 'review'))
  } finally {
    release.resolve()
  }
  await sim.advance(0)
  assert.equal(app.store.list('discussion').length, 0)
  assert.equal(app.store.list('slackWork').length, 0)
  const routing = await app.read('activity', activityResult, { stage: 'routing' })
  assert.equal(routing.summary.calls, 2)
  assert.equal(routing.summary.runs, 0)
  assert.equal(routing.summary.metered, 0)
  const traces = routing.entries.flatMap((event) => event.classification ?? [])
  assert.deepEqual(
    traces.map((call) => call.routing),
    [{ intent: 'review' }, { fallback: 'timeout' }],
  )
  assert.equal(traces[1]?.status, 'failed')
  assert.equal(traces[1]!.finishedAt! - traces[1]!.startedAt, 30000)
  sim.step('A stalled classifier released the queue exactly at 30 seconds', { calls })

  const result = assert.rejects(
    app.agent.run(
      {
        threadId: 'slow',
        runId: 'slow-chat',
        prompt: 'Check my report',
        provider: 'cod',
        model: 'test',
      },
      'web',
      () => {},
      undefined,
      'paired',
    ),
    /timed out/,
  )
  const signal = await chat.promise
  await sim.advance(119999)
  assert.equal(signal.aborted, false)
  await sim.advance(1)
  assert.ok(signal.aborted)
  await result
  assert.equal(app.store.read('thread', 'slow')?.turns.at(-1)?.status, 'failed')
  await app.restart()
  assert.ok(app.store.list('slackRequest').every((request) => request.intent === 'review'))
  assert.deepEqual(
    (await app.read('activity', activityResult, { stage: 'routing' })).entries,
    routing.entries,
  )
  sim.step('The chat deadline is independent of the classifier and both survive restart')
})
