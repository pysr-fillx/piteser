import assert from 'node:assert/strict'
import {
  workflowBrief,
  workflowDiscussionId,
  type Command,
  type SlackHistory,
  type SlackMention,
} from '@piteser/core'
import { activityResult } from '@piteser/core/operations/activity'
import { agentsResult } from '@piteser/core/operations/agents'
import {
  automationPageSize,
  automationsResult,
  type AutomationsQuery,
} from '@piteser/core/operations/automations'
import { intakeResult } from '@piteser/core/operations/intake'
import { workResult } from '@piteser/core/operations/work'
import { scenario } from '../harness.ts'

export default scenario('automations', async (sim) => {
  const day = 86_400_000
  let calls = 0
  let sends = 0
  const account = { teamId: 'TWORK', appId: 'AAPP', ownerId: 'UOWNER' }
  const app = await sim.boot({
    slack: {
      ...account,
      async send() {
        sends++
        return 'unknown'
      },
    },
    models: {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate() {
        calls++
        yield 'private-model-answer'
      },
    },
  })
  const read = (input: AutomationsQuery = {}) => app.read('automations', automationsResult, input)
  let sequence = 0
  const command = (command: Command, status = 200) =>
    app.send('/api/commands', { requestId: 'automation-' + ++sequence, command }, status)
  async function finish(id: string, cmd: Command) {
    const finished = Promise.withResolvers<string>()
    const detach = app.store.subscribe((event) => {
      if (
        event.id === id &&
        ['discussion.completed', 'discussion.failed', 'discussion.cancelled'].includes(event.type)
      )
        finished.resolve(event.type)
    })
    try {
      await command(cmd)
      assert.equal(await finished.promise, 'discussion.completed')
    } finally {
      detach()
    }
  }
  const empty = await read()
  assert.equal(empty.selected?.kind, 'slack')
  assert.equal(empty.slack.mentions, true)
  assert.deepEqual(empty.schedules, [])
  assert.equal((await read({ focus: { kind: 'workflow', id: 'missing' } })).selected, null)
  await app.post('automations', { focus: { kind: 'slack', ownerId: 'UOWNER' } }, 400)
  await app.post('automations', { focus: { kind: 'schedule', id: 'not/a/ref' } }, 400)
  await app.post('automations', { offset: -1 }, 400)
  assert.equal((await read()).revision, empty.revision)

  const specialist = sim.choose(['planner', 'reviewer'])
  const definition = {
    title: 'Weekly digest',
    brief: 'private-workflow-brief',
    finish: 'Identify missing reports.',
    inputs: ['Week'],
    specialistIds: [specialist],
  }
  await command({ type: 'workflow.create', definition })
  const job = (await read()).workflows[0]!
  const workflow = { kind: 'workflow', id: job.id } as const
  const config = {
    type: 'schedule.create',
    workflowId: job.id,
    workflowVersion: job.version,
  } as const
  const clock = {
    kind: 'time',
    cadence: 'daily',
    at: '09:01',
    weekday: 1,
    timeZone: 'Asia/Bangkok',
  } as const
  await command({ ...config, trigger: clock })
  await command({ ...config, trigger: { ...clock, weekday: 3 } }, 409)
  await command({ ...config, trigger: { kind: 'event', event: 'discussion.completed' } })
  const rules = (await read()).schedules
  const daily = rules.find((s) => s.trigger.kind === 'time')!
  const onEvent = rules.find((s) => s.trigger.kind === 'event')!
  const schedule = { kind: 'schedule', id: daily.id } as const
  const event = { kind: 'schedule', id: onEvent.id } as const
  async function checks(focus = schedule) {
    const { selected } = await read({ focus })
    assert.equal(selected?.kind, 'schedule')
    return selected.checks
  }
  assert.equal(daily.nextAt, sim.now() + 60_000)
  await sim.advance(59_999)
  assert.equal((await checks()).length, 0)
  await sim.advance(1)
  const first = (await checks())[0]!
  assert.equal(first.outcome, 'prepared')
  assert.equal(first.pending?.ready, false)
  const prepared = first.pending.work
  const draftItem = (await app.read('work', workResult, { lookup: prepared })).items[0]!
  assert.equal(draftItem.kind, 'question')
  assert.equal(draftItem.source, 'schedule')
  assert.equal(draftItem.status, 'review')
  assert.equal(draftItem.agents.length, 0)
  assert.equal(draftItem.intake?.entry, first.entry)
  assert.doesNotMatch(JSON.stringify(draftItem), /private-/)
  const arrival = await app.read('intake', intakeResult, { focus: draftItem.intake })
  assert.equal(arrival.view, 'source')
  assert.deepEqual(arrival.detail?.work, prepared)
  await command({ type: 'schedule.prepare', id: daily.id, expected: daily.version })
  const sameInstant = await checks()
  assert.deepEqual(
    sameInstant.map((check) => check.outcome),
    ['pending', 'prepared'],
  )
  assert.notEqual(sameInstant[0]!.entry, first.entry)
  assert.equal(sameInstant[1]!.entry, first.entry)
  const draft = app.store.list('question')[0]!
  await app.stop()
  const missed = sim.choose([2, 3, 4])
  await sim.advance(missed * day + 1)
  await app.restart()
  const recovered = await checks()
  assert.equal(recovered.length, 3)
  assert.equal(recovered[0]?.reason, 'catchup')
  assert.equal(recovered[0]?.dueAt, first.at + day)
  assert.equal(recovered[0]?.outcome, 'pending')
  await app.restart()
  assert.deepEqual(await checks(), recovered)
  assert.deepEqual(app.store.list('question'), [draft])
  assert.equal(calls, 0)
  assert.equal(sends, 0)
  sim.step('Offline days collapsed into one check of the same brief', { missed, calls, sends })

  const peer = await app.pair()
  await command({
    type: 'question.answer',
    id: draft.id,
    expected: draft.version,
    answers: ['private-input'],
  })
  const ready = await peer.read('automations', automationsResult, { focus: workflow })
  assert.equal(ready.workflows[0]?.pending?.ready, true)
  assert.equal(ready.workflows[0]?.pending?.scheduleId, daily.id)
  assert.equal(ready.selected?.kind, 'workflow')
  assert.equal(ready.selected.goal.team[0]?.id, specialist)
  assert.doesNotMatch(JSON.stringify(ready), /private-/)
  const question = app.store.list('question')[0]!
  const start = {
    type: 'workflow.start',
    id: question.id,
    expected: question.version,
    coordinator: app.store.read('bot', 'piteser')!,
    specialists: [app.store.read('bot', specialist)!],
    repositories: [[]],
    reviewedBrief: workflowBrief(question),
  } satisfies Command
  await command({ ...start, expected: draft.version }, 409)
  const work = { kind: 'discussion', id: workflowDiscussionId(draft.id) } as const
  await finish(work.id, start)
  const fromDraft = await app.read('work', workResult, { lookup: prepared })
  assert.equal(fromDraft.matching, 1)
  assert.equal(fromDraft.items[0]?.id, work.id)
  assert.equal(fromDraft.items[0]?.kind, 'discussion')
  assert.equal(fromDraft.items[0]?.intake?.entry, first.entry)
  await command(start, 409)
  const complete = await checks()
  assert.deepEqual(
    complete.filter((check) => check.work).map((check) => check.entry),
    [first.entry],
  )
  assert.equal(complete.at(-1)?.work?.assignment, 'completed')
  assert.equal((await checks(event)).length, 0)
  const result = (await read({ focus: workflow })).selected
  assert.equal(result?.kind, 'workflow')
  assert.deepEqual(result.work, [complete.at(-1)?.work])
  assert.doesNotMatch(JSON.stringify(result), /private-/)
  const intake = { ...schedule, entry: first.entry }
  const source = await app.read('intake', intakeResult, { focus: intake })
  assert.equal(source.view, 'source')
  assert.deepEqual(source.detail?.item.ref, intake)
  assert.equal(source.detail?.origin.kind, 'schedule')
  assert.equal(source.detail.origin.questionId, draft.id)
  assert.equal(source.detail.origin.outcome, 'prepared')
  assert.deepEqual((await app.read('work', workResult, { lookup: work })).items[0]?.intake, intake)
  assert.deepEqual(
    (await app.read('activity', activityResult, { work })).selected?.automation,
    schedule,
  )
  const profile = await app.read('agents', agentsResult, { id: specialist, scope: 'closed' })
  assert.ok(profile.selected?.assignments.some((item) => item.id === work.id))
  sim.step('Only the original draft owns the run across Intake, Work, Activity and Agents', {
    calls,
  })

  async function manual(id: string, project?: 'nep2') {
    await command({
      type: 'discussion.create',
      id,
      title: 'Manual request',
      body: 'private-task',
      project,
    })
    await finish(id, {
      type: 'discussion.start',
      id,
      participants: [{ provider: 'cod', model: 'test', name: 'Planner', role: 'Plan' }],
    })
  }
  await manual('other-project', 'nep2')
  assert.equal((await checks(event)).length, 0)
  await manual('manual')
  const fired = (await checks(event))[0]!
  assert.equal(fired.reason, 'event')
  assert.deepEqual(fired.triggeredBy, { kind: 'discussion', id: 'manual' })
  const triggerSource = await app.read('intake', intakeResult, {
    focus: { ...event, entry: fired.entry },
  })
  assert.equal(triggerSource.view, 'source')
  assert.deepEqual(triggerSource.detail?.triggeredBy, fired.triggeredBy)
  await command({ type: 'discussion.delete', id: 'manual' })
  await command({
    type: 'discussion.create',
    id: 'manual',
    title: 'New unrelated work',
    body: 'private-new',
  })
  assert.equal((await checks(event))[0]?.triggeredBy, undefined)
  sim.step('A replacement discussion never inherits a deleted event source')
  await command({
    type: 'workflow.edit',
    id: job.id,
    expected: job.version,
    definition: { ...definition, finish: 'Updated goal' },
  })
  const changed = await read({ focus: event })
  assert.ok(
    changed.schedules.every((item) => item.blocked && !item.enabled && item.last === 'unavailable'),
  )
  assert.equal(changed.selected?.kind, 'schedule')
  assert.equal(changed.selected.goal, undefined)
  assert.equal(changed.workflows[0]?.pending, undefined)
  assert.equal((await checks()).at(-1)?.work?.id, work.id)
  sim.step('Manual events respect project and workflow origin. A changed goal pauses both rules.')

  // Replay the same Slack thread from live events and overlapping history
  // windows. Only the isolated transport receives the simulated reply.
  const slack = { kind: 'slack' } as const
  const epoch = sim.now()
  const stamp = (ms: number) => ((epoch + ms) / 1000).toFixed(6)
  function incoming(ms: number, text: string): SlackMention {
    return {
      teamId: account.teamId,
      appId: account.appId,
      channelId: 'COPS',
      sender: 'human',
      senderId: 'USENDER',
      eventId: 'incoming-' + ms,
      threadTs: stamp(1000),
      messageTs: stamp(ms),
      text,
    }
  }
  const starts: number[] = []
  const history: SlackHistory<AbortSignal> = {
    channels: async () => [{ id: 'COPS', name: 'ops' }],
    async scan(_channel, window) {
      starts.push(window.since - epoch)
      if (starts.length === 1) {
        throw Object.assign(new Error('private-provider-error'), {
          code: 'rate_limited',
          retryAfterMs: 180_000,
        })
      }
      assert.ok(window.threads.includes(stamp(1000)))
      return [1000, 2000, 300_000]
        .filter((ms) => epoch + ms >= window.since && epoch + ms <= window.until)
        .map((ms) => ({
          ...incoming(ms, 'private-history'),
          observed: 'thread',
          recovered: window.recovered,
        }))
    },
    replay: async () => undefined,
  }
  app.agent.attachSlackHistory(account, history)
  const grant = () => app.agent.snapshot().slackMonitoring!.expected
  await command({ type: 'slack.monitor', expected: grant(), enabled: true })
  await sim.advance(0)
  assert.equal((await read()).slack.monitor?.channels, 1)
  await sim.advance(1000)
  await app.agent.slackInbox.receive(incoming(1000, 'private-live'))
  await command({ type: 'slack.allow', id: app.store.list('slackRequest')[0]!.id })
  await sim.advance(1000)
  const ping = incoming(2000, 'ping')
  await app.agent.slackInbox.receive(ping)
  await app.agent.slackInbox.receive(ping)
  assert.equal(sends, 1)
  const uncertain = app.store.list('slackRequest').find((item) => item.automatic)!
  assert.equal(uncertain.status, 'unknown')
  await command({
    type: 'slack.assess',
    id: uncertain.id,
    version: uncertain.version,
    replyVersion: uncertain.replyVersion,
    observation: 'found',
    text: uncertain.reply!,
  })
  await sim.advance(88_000)
  const limited = await read({ focus: slack })
  assert.match(limited.slack.monitor!.error!, /rate limiting/)
  assert.doesNotMatch(JSON.stringify(limited), /private-|ownerId|UOWNER|expected|grant/)
  assert.equal(limited.selected?.kind, 'slack')
  assert.equal(limited.selected.rules.length, 1)
  assert.equal(limited.selected.requests[0]?.assessment?.observation, 'found')
  assert.equal(limited.selected.requests[0]?.status, 'unknown')
  assert.equal(limited.selected.requests[0]?.automatic, true)
  await sim.advance(179_999)
  assert.deepEqual(starts, [0])
  await sim.advance(1)
  assert.deepEqual(starts, [0, 0])
  assert.equal((await read()).slack.monitor?.error, undefined)
  await app.stop()
  await sim.advance(400_000)
  await app.restart()
  app.agent.attachSlackHistory(account, history)
  await sim.advance(0)
  const resumed = (await read({ focus: slack })).selected
  assert.equal(resumed?.kind, 'slack')
  assert.equal(resumed.total, 3)
  assert.equal(resumed.requests[0]?.recovered, true)
  assert.equal(resumed.requests[0]?.observed, 'thread')
  assert.equal(resumed.requests[0]?.status, 'pending')
  assert.equal(starts[2], 225_000)
  assert.equal(sends, 1)
  sim.step('Slack retry and restart preserved the checkpoint and the unconfirmed send', {
    starts,
    sends,
  })

  for (let i = 0; i < automationPageSize; i++)
    await app.agent.slackInbox.receive(incoming(310_000 + i, 'private-batch'))
  const firstPage = (await read({ focus: slack })).selected
  const lastPage = (await read({ focus: slack, offset: automationPageSize })).selected
  assert.equal(firstPage?.kind, 'slack')
  assert.equal(lastPage?.kind, 'slack')
  assert.equal(firstPage.requests.length, automationPageSize)
  assert.equal(
    new Set([...firstPage.requests, ...lastPage.requests].map((item) => item.id)).size,
    automationPageSize + 3,
  )
  await app.restart({
    slack: { ...account, ownerId: 'UOTHER', send: () => assert.fail('Unexpected send') },
  })
  app.agent.attachSlackHistory({ ...account, ownerId: 'UOTHER' }, history)
  const rebound = await read({ focus: slack })
  assert.equal(rebound.slack.fixedRules, 0)
  assert.equal(rebound.slack.monitor?.enabled, false)
  assert.equal(rebound.selected?.kind, 'slack')
  assert.equal(rebound.selected.total, 0)
  sim.step('Owner change hid the prior installation’s sender rules and history')

  // Exercise both DST transitions through the live scheduling path. The
  // calendar skips March's missing wall time and fires November's first only.
  async function reopen(date: string) {
    await app.stop()
    await sim.advance(Date.parse(date) - sim.now())
    await app.restart()
  }
  await reopen('2027-03-14T00:00:00Z')
  const ny = { ...clock, timeZone: 'America/New_York', at: '02:30' }
  await command({ ...config, workflowVersion: changed.workflows[0]!.version, trigger: ny })
  const spring = (await read()).schedules.find((item) => item.enabled)!
  assert.equal(spring.nextAt, Date.parse('2027-03-15T06:30:00Z'))
  await command({ type: 'schedule.set', id: spring.id, expected: spring.version, enabled: false })
  await reopen('2027-11-07T04:00:00Z')
  const paused = (await read()).schedules.find((item) => item.id === spring.id)!
  assert.equal(paused.nextAt, undefined)
  await command({
    type: 'schedule.edit',
    id: paused.id,
    expected: paused.version,
    trigger: { ...ny, at: '01:30' },
    workflowId: paused.workflowId,
    workflowVersion: paused.workflowVersion,
  })
  const edited = (await read()).schedules.find((item) => item.id === spring.id)!
  assert.equal(edited.enabled, false)
  await command({ type: 'schedule.set', id: edited.id, expected: edited.version, enabled: true })
  const autumn = (await read()).schedules.find((item) => item.enabled)!
  assert.equal(autumn.nextAt, Date.parse('2027-11-07T05:30:00Z'))
  await sim.advance(90 * 60_000)
  await sim.advance(60 * 60_000)
  const final = await checks({ kind: 'schedule', id: autumn.id })
  assert.equal(final.length, 1)
  assert.equal(final[0]?.dueAt, autumn.nextAt)
  assert.equal(
    (await read()).schedules.find((item) => item.enabled)?.nextAt,
    Date.parse('2027-11-08T06:30:00Z'),
  )
  sim.step('Schedule respected both New York time changes', { checks: final.length })

  // A verification job can finish without proving delivery. The dashboard
  // must separate completion from the host's receipt and omit provider IDs.
  const report = {
    project: 'cashmine',
    title: 'Weekly report',
    channel: 'reports',
    channelId: 'CSECRET',
    botId: 'BSECRET',
    period: 'previous_week',
    offsetMinutes: 420,
  } as const
  let approved = true
  let verified = 0
  await app.restart({
    services: {
      connections: [],
      lookup: () => assert.fail('Unexpected lookup'),
      specialists: { scopes: {}, read: async () => 'private-project-evidence' },
      slackVerification: {
        select: Object.assign(() => undefined, { reports: () => (approved ? [report] : []) }),
        async verify(target) {
          verified++
          return { ...target, status: 'not_found' }
        },
      },
    },
  })
  const delivery = (await read()).workflows.find((item) => item.kind === 'delivery')!
  const focus = { kind: 'workflow', id: delivery.id } as const
  const prepare = { type: 'workflow.prepare', id: delivery.id, expected: delivery.version } as const
  const date = '2027-11-07'
  await command({ ...prepare, answers: [report.title, '#other', date] }, 422)
  await command({ ...prepare, answers: [report.title, '#reports', date] })
  const pending = app.store.list('question').find((item) => item.workflow.id === delivery.id)!
  const review = {
    type: 'workflow.start',
    id: pending.id,
    expected: pending.version,
    reviewedBrief: workflowBrief(pending),
    coordinator: app.store.read('bot', 'piteser')!,
    specialists: pending.workflow.specialistIds.map((id) => app.store.read('bot', id)!),
    repositories: pending.workflow.specialistIds.map(() => []),
  } satisfies Command
  approved = false
  await command(review, 409)
  assert.equal(verified, 0)
  approved = true
  await finish(workflowDiscussionId(pending.id), review)
  const verification = (await read({ focus })).selected
  assert.equal(verification?.kind, 'workflow')
  assert.equal(verification.goal.reports?.[0]?.channel, 'reports')
  assert.equal(verification.work[0]?.assignment, 'completed')
  assert.deepEqual(verification.work[0]?.delivery, { date, status: 'not_found' })
  assert.doesNotMatch(JSON.stringify(verification), /CSECRET|BSECRET|private-/)
  assert.equal(verified, 1)
  sim.step('The host checked the approved report and found no Slack delivery', { verified })
})
