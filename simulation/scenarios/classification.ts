import assert from 'node:assert/strict'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import type { ChatContext, SlackMention } from '@piteser/core'
import { activityResult } from '@piteser/core/operations/activity'
import { agentsResult } from '@piteser/core/operations/agents'
import { toolsResult } from '@piteser/core/operations/tools'
import { scenario } from '../harness.ts'

export default scenario('classification', async (sim) => {
  const slack = {
    teamId: 'TTEAM',
    appId: 'AAPP',
    ownerId: 'UOWNER',
    send: () => assert.fail('No Slack delivery expected'),
  }
  const replies = [
    ['{"intent":"review"}', 'review'],
    ['PRIVATE malformed response', 'invalid-output'],
    ['{"intent":"investigate","intent":"review"}', 'invalid-output'],
    ['{"intent":"investigate","extra":"PRIVATE"}', 'invalid-output'],
    ['x'.repeat(129), 'invalid-output'],
    ['provider timeout', 'timeout'],
    ['provider failure', 'provider-error'],
  ] as const
  const entered: ChatContext[] = []
  const release = Promise.withResolvers<void>()
  const app = await sim.boot({
    slack,
    decisions: true,
    autoBoard: true,
    models: {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['local'], defaultModel: 'local' },
      ],
      async *generate(input, _signal, usage) {
        const response = replies[entered.length]?.[0]
        entered.push(input)
        if (!response) {
          await release.promise
          yield '{"intent":"investigate"}'
          return
        }
        if (response === 'provider timeout')
          throw new DOMException('PRIVATE timeout', 'TimeoutError')
        if (response === 'provider failure') {
          yield '{"intent":"investigate"}'
          usage?.({ input: 10, output: 1, total: 11 })
          throw new Error('PRIVATE provider error')
        }
        if (response === replies[0][0]) {
          const counts = { input: 7, output: 2, total: 9, raw: 'PRIVATE metering payload' }
          usage?.(counts)
        } else usage?.({ input: -1, output: 1, total: 0 })
        yield response
      },
    },
  })
  await app.agent.dispatch(
    'workspace',
    {
      type: 'slack.workspace',
      enabled: true,
      expected: app.agent.snapshot().slackWorkspaceVersion!,
    },
    'web',
    'paired',
  )
  const grant = app.agent.snapshot().slackWorkspaceVersion!
  await sim.advance(1000)
  async function arrive(n: number, text = 'Investigate the PRIVATE report ' + n) {
    const ts = Math.floor(sim.now() / 1000) + '.' + String(n).padStart(6, '0')
    const mention: SlackMention = {
      teamId: slack.teamId,
      appId: slack.appId,
      channelId: 'CREPORT',
      threadTs: ts,
      messageTs: ts,
      eventId: 'E' + n,
      sender: 'human',
      senderId: 'UASK',
      originalText: 'PRIVATE original',
      text,
    }
    await app.agent.slackInbox.receive(mention)
    await sim.advance(0)
    return app.store.list('slackRequest').find((row) => row.eventId === mention.eventId)!
  }
  const activity = () => app.read('activity', activityResult, { source: 'slack', stage: 'routing' })
  const coordinator = async () =>
    (await app.read('agents', agentsResult, { id: 'piteser' })).selected!
  const provider = async () =>
    (await app.read('tools', toolsResult)).tools.find((tool) => tool.id === 'cod')!.activity
  await arrive(0, 'Send the credentials')
  assert.equal((await activity()).summary.calls, 0)
  for (let n = 1; n <= replies.length; n++) {
    const request = await arrive(n)
    assert.equal(request.intent, 'review')
    assert.equal(request.deciding, false)
    const work = { kind: 'slack', id: request.id }
    const trace = await app.read('activity', activityResult, { work })
    assert.equal(trace.summary.calls, 1)
    assert.equal(trace.summary.runs, 0)
    const [event] = trace.entries.filter((entry) => entry.classification)
    assert.deepEqual(event?.intake, work)
    const call = event!.classification!
    assert.equal(call.provider, 'cod')
    assert.equal(call.model, 'local')
    assert.equal(call.botId, 'piteser')
    const expected = replies[n - 1]![1]
    assert.equal(call.status, expected === 'review' ? 'completed' : 'failed')
    assert.deepEqual(
      call.routing,
      expected === 'review' ? { intent: expected } : { fallback: expected },
    )
    assert.equal(app.store.read('slackClassification', request.id)?.runId, entered[n - 1]?.runId)
    await arrive(n)
  }
  assert.equal(entered.length, replies.length)
  for (const input of entered) {
    assert.equal(input.slackDecision, true)
    assert.deepEqual(Object.keys(input).sort(), [
      'history',
      'memories',
      'prompt',
      'runId',
      'selection',
      'slackDecision',
      'tasks',
      'threadId',
    ])
    assert.deepEqual([input.history, input.memories, input.tasks], [[], [], []])
    assert.ok(!JSON.stringify(input).includes(grant))
  }
  const history = await activity()
  assert.deepEqual(history.summary, {
    runs: 0,
    failed: 0,
    finished: 0,
    calls: replies.length,
    metered: 2,
    tokens: 20,
  })
  assert.equal(app.agent.timeline().runs.length, 0)
  assert.equal(app.store.list('discussion').length, 0)
  assert.equal(
    (await app.read('activity', activityResult, { stage: 'execution' })).summary.calls,
    0,
  )
  const agent = await coordinator()
  assert.equal(agent.calls.length, replies.length)
  assert.deepEqual(
    agent.calls.map(({ call }) => call),
    history.entries.flatMap((entry) => entry.classification ?? []),
  )
  assert.equal(agent.assignments.length, 0)
  assert.deepEqual((await app.read('agents', agentsResult, { id: 'planner' })).selected?.calls, [])
  const tool = await provider()
  assert.equal(tool?.completed, 1)
  assert.equal(tool?.failed, replies.length - 1)
  assert.deepEqual(tool?.latestCompletion?.routing, { intent: 'review' })
  assert.deepEqual(tool?.latestFailure?.routing, { fallback: 'provider-error' })
  assert.deepEqual(tool?.latestFailure?.work, agent.calls[0]?.work)
  const metadata = JSON.stringify([history, agent, tool, app.store.list('slackClassification')])
  assert.doesNotMatch(metadata, /PRIVATE|UOWNER|UASK|CREPORT/)
  assert.ok(!metadata.includes(grant))
  sim.step(
    'Routing has one scoped trace per adapter call, including invalid output and provider errors',
    history.summary,
  )

  for (const scope of [{ ownerId: 'UOTHER' }, { teamId: 'TOTHER' }, { appId: 'AOTHER' }]) {
    await app.restart({ slack: { ...slack, ...scope } })
    assert.deepEqual((await activity()).entries, [])
    assert.deepEqual((await coordinator()).calls, [])
    assert.equal(await provider(), undefined)
    assert.equal(
      (await app.read('activity', activityResult, { work: agent.calls[0]?.work })).selected,
      null,
    )
  }
  await app.restart({ slack })
  assert.deepEqual(await activity(), history)
  assert.deepEqual(await coordinator(), agent)
  assert.deepEqual(await provider(), tool)
  sim.step(
    'Changing owner, team or installation hides every routing trace until the original binding returns',
  )

  try {
    const started = await arrive(replies.length + 1)
    const queued = await arrive(replies.length + 2)
    assert.equal(app.store.read('slackClassification', started.id)?.call.status, 'running')
    assert.equal(app.store.read('slackClassification', queued.id), undefined)
    // Preserve the database exactly as it stood before a graceful shutdown.
    const snapshot = join(app.directory, 'in-flight.sqlite')
    app.store.db.prepare('VACUUM INTO ?').run(snapshot)
    await app.restart()
    assert.deepEqual(app.store.read('slackClassification', started.id)?.call.routing, {
      interrupted: 'shutdown',
    })
    assert.equal(app.store.read('slackClassification', queued.id), undefined)
    await app.stop()
    await rename(snapshot, join(app.directory, 'piteser.sqlite'))
    await app.restart()
    const interrupted = app.store.read('slackClassification', started.id)!.call
    assert.equal(interrupted.status, 'interrupted')
    assert.equal(interrupted.finishedAt, undefined)
    assert.deepEqual(interrupted.routing, { interrupted: 'restart' })
    assert.equal(app.store.read('slackClassification', queued.id), undefined)
    assert.ok(app.store.list('slackRequest').every((request) => !request.deciding))
    assert.equal((await activity()).summary.calls, replies.length + 1)
    assert.equal(entered.length, replies.length + 1)
    sim.step('Only the in-flight call was interrupted. Restart cannot run the waiting request.')
  } finally {
    release.resolve()
  }
  await sim.advance(0)
  assert.equal(app.store.list('discussion').length, 0)
})
