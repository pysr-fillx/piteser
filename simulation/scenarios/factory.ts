import assert from 'node:assert/strict'
import { activityResult } from '@piteser/core/operations/activity'
import { agentsResult } from '@piteser/core/operations/agents'
import { healthResult } from '@piteser/core/operations/health'
import { intakeResult } from '@piteser/core/operations/intake'
import { toolsResult } from '@piteser/core/operations/tools'
import { workResult } from '@piteser/core/operations/work'
import { factory } from '../../demo/operations/factory.ts'
import { investigations } from '../../demo/operations/requests.ts'
import { scenario } from '../harness.ts'

// Drive the same Slack router, classifier, Board, worker, work projection and
// execution history as the UI demo. Only external transports are scripted.
export default scenario('factory', async (sim) => {
  const replay = factory()
  const log: string[] = []
  const app = await sim.boot({ ...replay.config, logOperations: (line) => log.push(line) })
  let deliver = replay.connect(app.agent)
  const pending = [...investigations]
  const cut = sim.choose(investigations)
  let executed = 0
  while (pending.length) {
    const sample = sim.choose(pending)
    pending.splice(pending.indexOf(sample), 1)
    const root = await deliver(sample, 'opener')
    const work = { kind: 'slack', id: root } as const
    const first = await app.read('activity', activityResult, { work, stage: 'execution' })
    assert.equal(first.summary.finished, 1)
    assert.equal(first.selected?.id, root)
    assert.equal(replay.outbound.length, 0)
    if (sample === cut) {
      await app.restart()
      deliver = replay.connect(app.agent)
      assert.deepEqual(
        await app.read('activity', activityResult, { work, stage: 'execution' }),
        first,
      )
      sim.step('Restart between an assignment and a follow-up', sample.key)
    }
    await sim.advance(sim.choose([500, 1600, 65000]))
    const reply = await deliver(sample, 'reply')
    const receipt = { kind: 'slack', id: reply } as const
    const followup = app.store.read('discussion', 'brief-' + reply)!
    assert.ok(
      followup.body.includes(sample.opener.replaceAll('’', "'")),
      'Missing original request for ' + sample.key,
    )
    assert.ok(
      !followup.body.includes(sample.outcome),
      'Only the sender’s question can carry forward',
    )
    const revision = app.store.revision
    await deliver(sample, sim.choose(['opener', 'reply'] as const), true)
    assert.equal(app.store.revision, revision)
    const source = await app.read('intake', intakeResult, { focus: receipt })
    assert.equal(source.view, 'source')
    assert.equal(source.detail?.origin.kind, 'slack')
    assert.equal(source.detail.origin.originalText, '<@UBOT> ' + sample.reply)
    assert.equal(source.detail.item.role, 'reply')
    assert.deepEqual(source.detail.work, work)
    assert.deepEqual(
      source.detail.context.entries.map((entry) => entry.ref.id),
      [root, reply],
    )
    const result = await app.read('work', workResult, {
      lookup: { kind: 'discussion', id: 'brief-' + reply },
    })
    assert.equal(result.matching, 1)
    assert.equal(result.total, ++executed)
    const item = result.items[0]!
    assert.equal(item.id, root)
    assert.equal(item.status, 'review')
    assert.equal(item.agents[0]?.id, 'piteser')
    assert.ok(item.agents.some((person) => person.id === sample.lead))
    assert.equal(item.aliases.length, 3)
    const team = await app.read('agents', agentsResult, { id: sample.lead })
    assert.ok(team.selected?.assignments.some((assignment) => assignment.id === root))
    const activity = await app.read('activity', activityResult, {
      work: receipt,
      stage: 'execution',
    })
    assert.equal(activity.summary.finished, 2)
    assert.equal(activity.summary.failed, 0)
    assert.equal(activity.summary.calls, item.agents.length * 2)
    assert.equal(activity.selected?.id, root)
    assert.ok(activity.entries.every((entry) => entry.work.id === root))
    const routing = await app.read('activity', activityResult, { work: receipt, stage: 'routing' })
    assert.equal(routing.summary.calls, 2)
    assert.equal(routing.summary.runs, 0)
    const classified = routing.entries.filter((entry) => entry.classification)
    assert.deepEqual(
      classified.map((entry) => entry.intake),
      [receipt, work],
    )
    assert.ok(classified.every((entry) => entry.work.id === root))
    const coordinator = await app.read('agents', agentsResult, { id: 'piteser' })
    assert.deepEqual(
      coordinator.selected?.calls
        .filter((entry) => entry.work.id === root)
        .map(({ call }) => call.routing),
      [undefined, { intent: 'investigate' }, undefined, { intent: 'investigate' }],
    )
    let page = await app.read('activity', activityResult, { work })
    // The follow-up supplies private context, so the Board writes its
    // draft review in the same transaction as the final response.
    assert.deepEqual(
      page.entries.slice(0, 2).map((entry) => [entry.type, entry.intake?.id]),
      [
        ['slack.review_requested', reply],
        ['discussion.completed', reply],
      ],
    )
    let total = 0
    for (;;) {
      total += page.summary.calls
      if (!page.next) break
      page = await app.read('activity', activityResult, { work, before: page.next })
    }
    assert.equal(total, activity.summary.calls + routing.summary.calls)
    sim.step('Follow-up and duplicate resolve to one work item and two runs', {
      case: sample.key,
      agents: item.agents.map((person) => person.id),
      runs: activity.summary.runs,
      delivery: 'pending',
    })
  }
  assert.equal((await app.read('intake', intakeResult)).view, 'feed')
  // A finished investigation is never a Slack receipt. Script an owner command at
  // the paired boundary and verify once-only claims for all three outcomes.
  let i = 0
  const receipts = app.agent.snapshot().slackRequests!.filter((r) => r.messageTs !== r.threadTs)
  for (const result of ['unknown', 'failed', 'sent'] as const) {
    const row = receipts[i++]!
    const command = {
      type: 'slack.reply',
      id: row.id,
      version: row.version,
      text: 'Simulated owner reply ' + i,
    }
    const request = { requestId: 'simulation-' + i, command }
    replay.delivery(result)
    await app.send('/api/commands', request)
    await app.send('/api/commands', request, 409)
    assert.equal(replay.outbound.length, i)
    assert.deepEqual(replay.outbound.at(-1), {
      channel: row.channelId,
      thread: row.threadTs,
      text: command.text,
    })
    const work = { kind: 'slack', id: row.id }
    const history = await app.read('activity', activityResult, { work, stage: 'delivery' })
    const expected =
      result === 'sent'
        ? 'slack.reply_sent'
        : result === 'failed'
          ? 'slack.reply_failed'
          : 'slack.delivery_unknown'
    assert.equal(history.entries[0]?.type, expected)
    assert.equal(history.entries.filter((entry) => entry.type === 'slack.reply_claimed').length, 1)
    sim.step('Native Slack destination and durable attempt', {
      result,
      events: history.entries.map((e) => e.type),
    })
  }
  const tools = await app.read('tools', toolsResult)
  const slack = tools.tools.find((entry) => entry.id === 'slack')
  assert.equal(slack?.activity?.uncertain, 1)
  assert.equal(slack?.activity?.completed, 1)
  assert.equal(slack?.activity?.failed, 1)
  const health = await app.read('health', healthResult)
  assert.ok(health.routes.filter((route) => route.count).every((route) => !route.errors))
  const logs = log.join('\n')
  assert.match(logs, /slack.delegated/)
  assert.doesNotMatch(
    logs,
    /message:|originalText|A4|Toobit|Coinbase|Simulated owner reply|UOWNER|gpt-6/,
  )
  await app.restart()
  assert.equal(replay.outbound.length, 3)
  assert.equal((await app.read('work', workResult)).total, investigations.length)
  assert.equal((await app.read('work', workResult, { status: 'blocked' })).matching, 1)
  sim.step('A replayed command or process restart cannot repeat delivery', {
    attempts: replay.outbound.length,
  })
})
