import assert from 'node:assert/strict'
import { brief, type Command } from '@piteser/core'
import { decisionWork, workResult } from '@piteser/core/operations/work'
import { activityResult } from '@piteser/core/operations/activity'
import { scenario } from '../harness.ts'

// Display the action that still belongs in the Inbox. A later chat reply
// cannot close it, and preparing a replacement search grants no permission.
export default scenario('review-links', async (sim) => {
  let lookups = 0
  const app = await sim.boot({
    models: {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate(input) {
        if (input.prompt === 'Search')
          yield JSON.stringify({ piteser: { kind: 'search', service: 'github', query: 'notes' } })
        else yield 'Private report'
      },
    },
    services: {
      connections: [{ id: 'github', available: true, description: 'Local' }],
      async lookup() {
        lookups++
        throw new Error('offline')
      },
    },
  })
  let n = 0
  const dispatch = (command: Command) =>
    app.send('/api/commands', { requestId: 'review-' + ++n, command })
  for (const source of ['web', 'slack', 'telegram'] as const) {
    const threadId = 'chat-' + source
    const work = { kind: 'thread', id: threadId } as const
    const ask = (entry: string, prompt: string) =>
      app.agent.run(
        { threadId, runId: threadId + '-' + entry, provider: 'cod', model: 'test', prompt },
        source,
        () => {},
        undefined,
        'paired',
      )
    const read = async () => (await app.read('work', workResult, { lookup: work })).items[0]!
    const check = async (id: string, status: 'failed' | 'review') => {
      const current = await read()
      const review = current.review
      assert.equal(current.status, status)
      assert.equal(review?.kind, 'approval')
      assert.equal(review.id, id)
      assert.equal(current.intake?.entry, threadId + '-first')
      const decision = brief(app.agent.snapshot()).decisions.find(
        (item) => item.kind === 'approval' && item.value.id === id,
      )
      assert.ok(decision)
      assert.deepEqual(decisionWork(decision), work)
      return { kind: review.kind, id: review.id, expected: review.expected }
    }
    const count = lookups
    await ask('first', 'Search')
    const first = app.store.list('approval').find((a) => a.threadId === threadId)!
    await dispatch({ type: 'approval.decide', id: first.id, approve: true })
    await check(first.id, 'failed')
    await ask('second', 'Unrelated question')
    await check(first.id, 'failed')
    await app.restart()
    const request = await check(first.id, 'failed')
    await dispatch({ type: 'inbox.search', ...request, resolution: 'request' })
    const retry = app.store.read('inbox', 'approval:' + first.id)!.replacementId!
    await check(retry, 'review')
    assert.equal(lookups, count + 1)
    await dispatch({ type: 'approval.decide', id: retry, approve: true })
    const failure = await check(retry, 'failed')
    assert.equal(lookups, count + 2)
    const trace = (await app.read('activity', activityResult, { work })).entries.filter(
      (e) => e.action === 'search',
    )
    assert.equal(trace.filter((e) => e.type === 'approval.requested').length, 2)
    assert.equal(trace.filter((e) => e.type === 'action.failed').length, 2)
    assert.ok(trace.every((e) => e.intake?.entry === threadId + '-first'))
    await dispatch({ type: 'inbox.search', ...failure, resolution: 'close' })
    await app.restart()
    const closed = await read()
    assert.equal(closed.review, undefined)
    assert.equal(closed.status, 'completed')
    assert.equal(closed.intake?.entry, threadId + '-second')
    sim.step(
      'Review follows the original turn through a failed search and an explicit replacement',
      { source, lookups },
    )
  }
})
