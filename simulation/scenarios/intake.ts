import assert from 'node:assert/strict'
import { createChannelHandler } from '../../apps/bot/src/channels/handler.ts'
import { identity, message } from '../../demo/fixture.ts'
import { makeRouter } from '../../packages/slack/src/router.ts'
import {
  contextSize,
  intakePageSize,
  intakeResult,
  type IntakeQuery,
  type IntakeRef,
} from '@piteser/core/operations/intake'
import { scenario } from '../harness.ts'

export default scenario('intake', async (sim) => {
  const app = await sim.boot({
    slack: { ...identity, send: () => assert.fail('Unexpected external reply') },
    models: {
      providers: () => [
        { id: 'cod', label: 'Codex', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate() {
        yield 'Saved response'
      },
    },
  })
  async function feed(input: IntakeQuery = {}) {
    const result = await app.read('intake', intakeResult, input)
    assert.equal(result.view, 'feed')
    return result
  }
  async function detail(focus: IntakeRef) {
    const result = await app.read('intake', intakeResult, { focus })
    assert.equal(result.view, 'source')
    return result.detail
  }
  const connect = () =>
    makeRouter(
      identity,
      () => assert.fail('Unexpected DM'),
      () => assert.fail('Unexpected public message'),
      (problem) => assert.fail(problem),
      (incoming) => app.agent.slackInbox.receive(incoming),
    )
  const route = connect()
  const timestamp = (suffix: number) =>
    Math.floor(sim.now() / 1000) + '.' + String(suffix).padStart(9, '0')
  const rootTs = timestamp(10)
  const envelope = (n: number, text: string, channel = 'CREPORTS') =>
    message(
      {
        type: 'app_mention',
        user: 'UMAYA',
        channel,
        channel_type: 'channel',
        ts: timestamp(n),
        ...(n === 10 ? {} : { thread_ts: rootTs }),
        text,
        user_profile: { display_name: 'Maya', team: 'TTEST', email: 'unrelated@example.test' },
      },
      { event_id: 'Ev' + n, token: 'transport-only' },
    )
  const incoming = envelope(18, '  <@UBOT> Any update?\n')
  await route(envelope(10, '<@UBOT> Check the report'))
  await route(incoming)
  await route(envelope(15, '<@UBOT> It came in late'))
  await route(envelope(16, '<@UBOT> OTHER_CHANNEL', 'COTHER'))
  await route(incoming)

  const first = await feed({ source: 'slack' })
  assert.equal(first.counts.slack, 4)
  assert.doesNotMatch(JSON.stringify(first), /transport-only|example.test|originalText|UBOT|Ev18/)
  const replies = await feed({ role: 'reply', search: 'ANY UPDATE' })
  assert.equal(replies.entries.length, 1)
  const ref = replies.entries[0]!.ref
  const selected = await detail(ref)
  assert.ok(selected)
  assert.equal(selected.item.sender, 'Maya')
  assert.equal(selected.origin.kind, 'slack')
  assert.equal(selected.origin.originalText, incoming.event.text)
  assert.equal(selected.origin.threadTs, rootTs)
  assert.deepEqual(
    selected.context.entries.map((entry) => entry.preview),
    ['Check the report', 'It came in late', 'Any update?'],
  )
  assert.ok(selected.context.root)
  assert.doesNotMatch(JSON.stringify(selected), /OTHER_CHANNEL|transport-only|example.test|ownerId/)
  sim.step('Thread ordered by native message time', {
    arrivals: first.counts.slack,
    thread: selected.context.total,
  })

  // This persisted row represents a previous installation in an upgraded store.
  const old = app.store.read('slackRequest', ref.id)!
  app.store.commit(null, {
    type: 'slack.mention_received',
    slackRequest: {
      ...old,
      id: 'former',
      ownerId: 'UFORMER',
      text: 'Prior owner',
      originalText: 'PRIVATE_PRIOR_OWNER',
    },
  })
  await app.restart()
  await connect()(incoming)
  assert.deepEqual(await detail(ref), selected)
  assert.equal((await feed()).counts.slack, 4)
  assert.equal(await detail({ kind: 'slack', id: 'former' }), null)
  await app.post('intake', { focus: ref, ownerId: 'UFORMER' }, 400)
  sim.step('Restart retained one receipt and isolated the prior owner')

  const afterRestart = connect()
  for (let n = 0; n < contextSize + 3; n++) {
    await afterRestart(envelope(50 + n, '<@UBOT> More evidence ' + n, 'CMISSING'))
  }
  const firstReply = (await feed({ search: 'More evidence 0' })).entries[0]!
  const incomplete = await detail(firstReply.ref)
  assert.equal(incomplete?.context.root, undefined)
  assert.equal(incomplete?.context.entries.length, contextSize)
  assert.ok(incomplete.context.next)
  assert.ok((await detail(incomplete.context.next))?.context.previous)
  sim.step('Paged replies preserved a missing root', { retained: incomplete.context.total })

  const handle = createChannelHandler(app.agent)
  const dm = {
    source: 'telegram',
    account: ['1', '2'],
    conversation: ['2', 'main'],
    deliveryId: '123',
    text: 'ask Original question',
  } as const
  await handle(dm)
  await handle(dm)
  await handle({ ...dm, deliveryId: '124', text: 'ask Follow-up' })
  const original = (await feed({ source: 'telegram' })).entries[0]!
  const run = (threadId: string, runId: string, prompt: string) =>
    app.agent.run(
      {
        threadId,
        runId,
        prompt,
        provider: 'cod',
        model: 'test',
      },
      'web',
      () => {},
    )
  // Reproduce a historical client writing private turns to a channel thread.
  await run(original.ref.id, 'mixed', 'Legacy private continuation')
  const chat = await detail({ kind: 'thread', id: original.ref.id })
  assert.equal(chat?.context.total, 2)
  assert.equal(chat?.message, 'Follow-up')
  assert.doesNotMatch(JSON.stringify(chat), /Legacy private|telegram:123/)
  await run(original.ref.id, original.ref.entry!, 'Conflicting receipt')
  assert.equal(await detail(original.ref), null)
  await app.agent.dispatch('remove', { type: 'thread.delete', id: original.ref.id }, 'web')
  assert.equal((await feed()).counts.telegram, 0)
  sim.step('DM duplication, mixed legacy receipts and removal stayed scoped')

  for (let n = 0; n < intakePageSize + 2; n++)
    await run('room', 't' + n, 'Read ' + n + ' x'.repeat(120) + 'TAIL')
  const page = await feed({ source: 'web', search: 'read' })
  assert.ok(page.next)
  assert.equal(page.entries.length, intakePageSize)
  assert.doesNotMatch(JSON.stringify(page), /TAIL|Saved response/)
  await sim.advance(1)
  await run('room', 'fresh', 'Read this first')
  const rest = await feed({ source: 'web', search: 'READ', after: page.next })
  assert.equal(rest.entries.length, 2)
  assert.equal(
    new Set([...page.entries, ...rest.entries].map((item) => item.ref.entry)).size,
    intakePageSize + 2,
  )
  sim.step('New arrivals did not shift the feed cursor', {
    first: page.entries.length,
    next: rest.entries.length,
  })

  await app.agent.dispatch(
    'make-report',
    {
      type: 'workflow.create',
      definition: {
        title: 'Review reports',
        brief: 'Check the report',
        finish: 'Share private findings',
        inputs: ['Week'],
        specialistIds: ['planner'],
      },
    },
    'web',
    'device',
  )
  const workflow = app.agent.snapshot().workflows![0]!
  const dueAt = Math.floor(sim.now() / 60000) * 60000 + 60000
  await app.agent.dispatch(
    'schedule-report',
    {
      type: 'schedule.create',
      workflowId: workflow.id,
      workflowVersion: workflow.version,
      trigger: {
        kind: 'time',
        cadence: 'daily',
        timeZone: 'UTC',
        weekday: 1,
        at: new Date(dueAt).toISOString().slice(11, 16),
      },
    },
    'web',
    'device',
  )
  await sim.advance(dueAt - sim.now())
  await app.restart()
  const check = (await feed({ source: 'schedule' })).entries[0]!
  const rule = app.agent.snapshot().schedules![0]!
  await app.agent.dispatch(
    'check-again',
    { type: 'schedule.prepare', id: rule.id, expected: rule.version },
    'web',
    'device',
  )
  const clock = await detail(check.ref)
  assert.equal(clock?.origin.kind, 'schedule')
  assert.equal(clock.origin.dueAt, dueAt)
  assert.equal(clock.item.status, 'prepared')
  assert.equal(clock.context.total, 2)
  assert.equal((await detail({ kind: 'schedule', id: rule.id }))?.item.status, 'pending')
  sim.step('Clock and manual checks shared one pending brief', { checks: clock.context.total })
})
