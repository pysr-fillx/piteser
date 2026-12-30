import assert from 'node:assert/strict'
import {
  formatScheduleTime,
  privateScheduleTeam,
  scheduleZone,
  workflowBrief,
  workflowDiscussionId,
  type Command,
  type ScheduleTrigger,
} from '@piteser/core'
import { automationsResult } from '@piteser/core/operations/automations'
import { workResult, type WorkRef } from '@piteser/core/operations/work'
import { createChannelHandler } from '../../apps/bot/src/channels/handler.ts'
import { scenario, type SimulatedApp, type Simulation } from '../harness.ts'

const reports = { kind: 'event', event: 'task.reported' } as const

function owner(sim: Simulation, app: SimulatedApp) {
  let n = 0
  const command = (command: Command, status = 200) =>
    app.send('/api/commands', { requestId: 'schedule-' + ++n, command }, status)
  async function create(title: string, trigger: ScheduleTrigger, automatic = false) {
    await command({
      type: 'workflow.create',
      definition: {
        title,
        brief: 'Check local evidence.',
        finish: 'Summarize discrepancies privately.',
        inputs: automatic ? [] : ['Period'],
        specialistIds: ['reviewer'],
      },
    })
    const job = app.store.list('workflow')[0]!
    await command({
      type: 'schedule.create',
      workflowId: job.id,
      workflowVersion: job.version,
      trigger,
      privateRun: automatic ? privateScheduleTeam(job, app.agent.snapshot()) : undefined,
    })
    return app.store.list('schedule')[0]!
  }
  const rule = (id: string) => app.store.read('schedule', id)!
  async function inspect(id: string) {
    const result = await app.read('automations', automationsResult, {
      focus: { kind: 'schedule', id },
    })
    assert.doesNotMatch(JSON.stringify(result), /private-|privateRunKey|ERR_SQLITE|INSERT/)
    assert.equal(result.selected?.kind, 'schedule')
    return {
      rule: result.schedules.find((rule) => rule.id === id)!,
      checks: result.selected.checks,
    }
  }
  async function report(title: string) {
    await command({ type: 'task.delegate', botId: 'planner', title })
    await sim.advance(0)
    const task = app.store.list('task').find((item) => item.title === title)!
    assert.equal(task.work?.status, 'completed')
    return { kind: 'task', id: task.id } as const
  }
  async function start(id: string) {
    const original = app.store.read('question', id)!
    await command({ type: 'question.answer', id, expected: original.version, answers: ['Monday'] })
    const draft = app.store.read('question', id)!
    assert.deepEqual(draft.scheduleOrigin, original.scheduleOrigin)
    const start = {
      type: 'workflow.start',
      id,
      expected: draft.version,
      coordinator: app.store.read('bot', 'piteser')!,
      specialists: [app.store.read('bot', 'reviewer')!],
      repositories: [[]],
      reviewedBrief: workflowBrief(draft),
    } satisfies Command
    await command(start)
    await sim.advance(0)
    await command(start, 409)
    const post = app.store.read('discussion', workflowDiscussionId(id))!
    assert.equal(post.run?.status, 'completed')
    return post
  }
  const work = async (lookup: WorkRef) => {
    const result = await app.read('work', workResult, { lookup })
    assert.equal(result.matching, 1)
    return result.items[0]!
  }
  return { command, create, rule, inspect, report, work, start }
}

async function concurrent(sim: Simulation) {
  const logs: string[] = []
  const app = await sim.boot({ logOperations: (line) => logs.push(line) })
  const { create, inspect, rule } = owner(sim, app)
  const clock = {
    kind: 'time',
    cadence: 'daily',
    at: '02:01',
    weekday: 1,
    timeZone: 'UTC',
  } as const
  const healthy = await create('Calendar A', clock)
  const failing = await create('Calendar B', clock, true)
  const due = failing.nextAt!
  assert.equal(healthy.nextAt, due)
  assert.equal(app.store.list('schedule')[0]?.id, failing.id)
  assert.match(failing.id, /^[a-z0-9-]+$/i)
  app.store.db.exec(
    "CREATE TEMP TRIGGER fail_first AFTER INSERT ON events WHEN NEW.type='schedule.checked' AND NEW.entity='" +
      failing.id +
      "' BEGIN SELECT RAISE(ABORT,'private-storage-diagnostic'); END",
  )
  await sim.advance(due - sim.now())
  assert.equal(rule(healthy.id).history[0]?.at, due)
  assert.equal(rule(healthy.id).history[0]?.outcome, 'prepared')
  assert.equal(app.store.list('question').length, 1)
  // Fail the first attempt and three retries. A restart removes the temporary
  // fault, but must still respect the next retry deadline.
  for (const [index, delay] of [15_000, 30_000, 60_000, 60_000].entries()) {
    const before = rule(failing.id)
    assert.equal(before.version, failing.version)
    assert.equal(before.through, failing.through)
    assert.equal(before.nextAt, due)
    assert.deepEqual(before.history, [])
    assert.equal(app.store.list('discussion').length, 0)
    assert.deepEqual(before.retry, {
      category: 'storage',
      failedAt: sim.now(),
      retryAt: sim.now() + delay,
      since: due,
      attempts: index + 1,
    })
    if (index === 3) await app.restart()
    await sim.advance(delay - 1)
    const status = await inspect(failing.id)
    assert.deepEqual(status.rule.retry, before.retry)
    assert.equal(status.rule.overdueMs, sim.now() - due)
    assert.equal(status.checks.length, 0)
    assert.equal((await inspect(healthy.id)).rule.overdueMs, 0)
    assert.equal(rule(healthy.id).history.length, 1)
    await sim.advance(1)
  }
  const recovered = rule(failing.id)
  assert.equal(recovered.retry, undefined)
  assert.equal(recovered.history.length, 1)
  assert.equal(recovered.history[0]?.dueAt, due)
  assert.equal(recovered.history[0]?.outcome, 'started')
  assert.equal(recovered.nextAt, due + 86_400_000)
  assert.equal((await inspect(failing.id)).rule.overdueMs, 0)
  const post = app.store.list('discussion')[0]!
  assert.equal(post.run?.status, 'completed')
  assert.equal(post.scheduleOrigin?.automatic, true)
  assert.equal(post.scheduleOrigin?.version, failing.version)
  assert.equal(post.scheduleOrigin?.dueAt, due)
  assert.equal(logs.filter((line) => line.includes('"event":"schedule.retrying"')).length, 4)
  assert.doesNotMatch(logs.join(''), /private-|Calendar|INSERT|ERR_SQLITE/)
  await app.restart()
  assert.equal(app.store.list('discussion').length, 1)
  assert.equal(rule(healthy.id).history.length, 1)
  await sim.advance(recovered.nextAt! - sim.now())
  assert.equal(rule(failing.id).history.length, 2)
  assert.equal(rule(failing.id).history[0]?.at, recovered.nextAt)
  assert.equal(rule(healthy.id).history.length, 2)
  sim.step('One healthy draft on time, four rolled-back attempts and one private run after restart')
  await app.stop()
}

async function storageOutage(sim: Simulation) {
  const logs: string[] = []
  const app = await sim.boot({ logOperations: (line) => logs.push(line) })
  const { create, inspect, rule, report, command } = owner(sim, app)
  const first = await create('Receipt outage', reports)
  app.store.db.exec(`CREATE TEMP TRIGGER offline AFTER INSERT ON events
    WHEN NEW.type IN ('schedule.checked', 'schedule.retrying')
    BEGIN SELECT RAISE(ABORT,'private-journal-diagnostic'); END`)
  const response = await fetch(app.origin + '/api/events', {
    headers: { origin: app.origin, cookie: app.cookie },
  })
  assert.equal(response.status, 200)
  const stream = response.body!.getReader()
  try {
    const source = await report('private-initial')
    let frames = ''
    while (!frames.includes('event: schedule\ndata: unavailable\n\n')) {
      const next = await stream.read()
      assert.equal(next.done, false)
      frames += new TextDecoder().decode(next.value)
    }
    assert.ok(!frames.includes(first.id) && !frames.includes(source.id))
    assert.doesNotMatch(frames, /private-|ERR_SQLITE|INSERT/)
  } finally {
    await stream.cancel()
  }
  assert.equal(rule(first.id).retry, undefined)
  assert.equal(rule(first.id).through, first.through)
  const { retry } = (await inspect(first.id)).rule
  assert.equal(retry?.category, 'storage')
  assert.ok(retry.sourceRevision)
  assert.deepEqual(
    logs.filter((line) => line.includes('schedule.unavailable')).map((line) => JSON.parse(line)),
    [{ service: 'piteser', event: 'schedule.unavailable', at: sim.now() }],
  )
  await sim.advance(1000)
  await report('private-later')
  const stillWaiting = await inspect(first.id)
  assert.deepEqual(stillWaiting.rule.retry, retry)
  assert.equal(stillWaiting.rule.overdueMs, 1000)
  app.store.db.exec('DROP TRIGGER offline')
  await sim.advance(retry.retryAt - sim.now())
  const [later, original] = rule(first.id).history
  assert.equal(original?.outcome, 'prepared')
  assert.equal(original.sourceRevision, retry.sourceRevision)
  assert.equal(later?.outcome, 'pending')
  assert.ok(later.sourceRevision! > original.sourceRevision)
  assert.equal(app.store.list('question')[0]?.scheduleOrigin?.sourceRevision, retry.sourceRevision)
  assert.equal((await inspect(first.id)).rule.retry, undefined)
  sim.step('An unavailable retry journal signaled only metadata and preserved the first cause')

  // Make the entire schedule inventory unreadable between a real report
  // commit and the queued scheduler scan, then restore it without new work.
  const detach = app.store.subscribe(({ type }) => {
    if (type === 'task.reported')
      app.store.db.exec(`CREATE TEMP VIEW entities AS
        SELECT kind,id,CASE WHEN kind='schedule' THEN 'private-invalid-json' ELSE data END AS data,version
        FROM main.entities`)
  })
  try {
    await command({ type: 'task.delegate', botId: 'planner', title: 'private-during-outage' })
    await sim.advance(0)
  } finally {
    detach()
    app.store.db.exec('DROP VIEW temp.entities')
  }
  assert.equal(rule(first.id).history.length, 2)
  await sim.advance(59_999)
  assert.equal(rule(first.id).history.length, 2)
  await sim.advance(1)
  assert.equal(rule(first.id).history.length, 3)
  assert.equal(logs.filter((line) => line.includes('schedule.unavailable')).length, 2)
  assert.doesNotMatch(logs.join(''), /private-|ERR_SQLITE/)
  sim.step('The global scan resumed an event-only rule after an inventory outage')
  await app.stop()
}

async function calendar(sim: Simulation) {
  const logs: string[] = []
  const app = await sim.boot({ logOperations: (line) => logs.push(line) })
  const { command, create, rule, inspect } = owner(sim, app)
  const zone = scheduleZone.safeParse('America/Coyhaique').success
    ? 'America/Coyhaique'
    : 'America/Santiago'
  const clock = (timeZone: string): ScheduleTrigger => ({
    kind: 'time',
    cadence: 'daily',
    weekday: 1,
    timeZone,
    at: new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(sim.now() + 60_000),
  })
  const healthy = await create('UTC review', clock('UTC'))
  const local = await create('Local review', clock(zone))
  const paused = await create('Paused review', clock(zone))
  await command({ type: 'schedule.set', id: paused.id, expected: paused.version, enabled: false })
  const due = local.nextAt!
  assert.equal(healthy.nextAt, due)
  const formatter = Intl.DateTimeFormat
  try {
    // Simulate a replacement host with older time zone data. The SQL
    // records and the other calendars are untouched.
    Intl.DateTimeFormat = new Proxy(formatter, {
      construct(target, args) {
        if (args[1]?.timeZone === zone) throw new RangeError('private-calendar-error')
        return Reflect.construct(target, args)
      },
    })
    await app.restart()
    await sim.advance(due - sim.now())
    assert.equal(rule(healthy.id).history[0]?.at, due)
    const { rule: waiting, checks } = await inspect(local.id)
    assert.equal(waiting.retry?.category, 'calendar')
    assert.equal(waiting.nextAt, due)
    assert.equal(waiting.through, local.through)
    assert.equal(checks.length, 0)
    assert.equal(formatScheduleTime(due, zone), new Date(due).toUTCString())
    await command(
      {
        type: 'schedule.create',
        workflowId: healthy.workflowId,
        workflowVersion: healthy.workflowVersion,
        trigger: local.trigger,
      },
      400,
    )
    await command(
      {
        type: 'schedule.set',
        id: paused.id,
        expected: rule(paused.id).version,
        enabled: true,
      },
      409,
    )
    assert.equal(rule(paused.id).enabled, false)
    await app.restart()
    assert.deepEqual(rule(local.id).retry, waiting.retry)
    await sim.advance(60_000)
    await sim.advance(60_000)
    assert.equal((await inspect(local.id)).rule.overdueMs, 120_000)
    assert.equal((await inspect(healthy.id)).checks.length, 1)
    assert.ok(!logs.some((line) => line.includes('schedule.unavailable')))
    assert.doesNotMatch(logs.join(''), /private-calendar-error/)
  } finally {
    Intl.DateTimeFormat = formatter
  }
  await sim.advance(rule(local.id).retry!.retryAt - sim.now())
  const recovered = rule(local.id)
  assert.equal(recovered.history.length, 1)
  assert.equal(recovered.history[0]?.dueAt, due)
  assert.equal(recovered.retry, undefined)
  assert.ok(recovered.nextAt! > sim.now())
  assert.equal(rule(healthy.id).history.length, 1)
  sim.step('An unavailable time zone backed off independently until its calendar returned')
  await app.stop()
}

async function revoke(sim: Simulation) {
  const app = await sim.boot()
  const { command, create, report, rule } = owner(sim, app)
  const original = await create('Private review', reports, true)
  app.store.db.exec(`CREATE TEMP TRIGGER fail_start AFTER INSERT ON events
    WHEN NEW.type='discussion.started' BEGIN SELECT RAISE(ABORT,'private-start-error'); END`)
  await report('private-before-pause')
  const waiting = rule(original.id)
  assert.ok(waiting.retry?.sourceRevision)
  assert.equal(waiting.through, original.through)
  assert.deepEqual(waiting.history, [])
  assert.deepEqual(app.store.list('discussion'), [])
  const set = (enabled: boolean) =>
    command({ type: 'schedule.set', id: original.id, expected: rule(original.id).version, enabled })
  await set(false)
  assert.equal(rule(original.id).retry, undefined)
  await set(true)
  await sim.advance(waiting.retry.retryAt - sim.now())
  assert.deepEqual(rule(original.id).history, [])
  const source = await report('private-before-delete')
  const retry = rule(original.id).retry!
  assert.ok(retry.sourceRevision! > waiting.retry.sourceRevision)
  await command({ type: 'task.delete', id: source.id })
  await app.restart()
  assert.deepEqual(rule(original.id).retry, retry)
  await sim.advance(retry.retryAt - sim.now())
  assert.equal(rule(original.id).retry, undefined)
  assert.deepEqual(rule(original.id).history, [])
  assert.deepEqual(app.store.list('discussion'), [])
  await report('private-after-recovery')
  assert.equal(rule(original.id).history.length, 1)
  assert.equal(app.store.list('discussion').length, 1)
  sim.step(
    'Pausing revoked an outstanding attempt, and a deleted event could not start private work',
  )
  await app.stop()
}

async function accountChanges(sim: Simulation) {
  const slack = {
    teamId: 'TTEAM',
    appId: 'AAPP',
    ownerId: 'UOWNER',
    send: () => assert.fail('Unexpected Slack send'),
  }
  const other = { ...slack, ownerId: 'UOTHER' }
  const calls: string[] = []
  const app = await sim.boot({
    slack,
    models: {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate(input) {
        if (input.boardRole) calls.push(input.boardRole)
        if (input.prompt === 'Propose a task')
          yield '{"piteser":{"kind":"task","title":"private-handoff"}}'
        else yield 'Private response'
      },
    },
  })
  const { command, create, rule, inspect, report } = owner(sim, app)
  const review = await create('Private review', reports, true)
  const current = () => rule(review.id)
  const interrupt = () =>
    app.store.db.exec(`CREATE TEMP TRIGGER interrupt AFTER INSERT ON events
    WHEN NEW.type='schedule.checked' BEGIN SELECT RAISE(ABORT,'private-storage-error'); END`)
  async function dm(deliveryId: string, text: string) {
    const answer = await createChannelHandler(app.agent)({
      source: 'slack',
      account: [slack.teamId, slack.appId, slack.ownerId],
      conversation: ['DDM', 'main'],
      deliveryId,
      text,
    })
    assert.ok(answer)
    await sim.advance(0)
  }

  interrupt()
  await dm('command', 'delegate Planner private-command')
  const retry = current().retry!
  assert.equal(retry.retryAt, sim.now() + 15_000)
  await app.restart({ slack: other })
  assert.equal((await app.read('work', workResult)).total, 0)
  await sim.advance(retry.retryAt - sim.now())
  assert.deepEqual(calls, [])
  assert.deepEqual(current().history, [])
  assert.equal(current().through, review.through)
  assert.equal(current().retry, undefined)
  assert.deepEqual(app.store.list('discussion'), [])
  await app.restart({ slack })
  await sim.advance(0)
  assert.equal(current().history[0]?.sourceRevision, retry.sourceRevision)
  assert.equal(calls.length, 2)
  sim.step('Only restoring the original account made its failed private review eligible again')

  // A proposal approved in the paired app has a turn owner, without a
  // task-command receipt. Start the replacement process after its deadline.
  interrupt()
  await dm('proposal', 'ask Propose a task')
  const approval = app.store.list('approval')[0]!
  await command({ type: 'approval.decide', id: approval.id, approve: true })
  const task = app.store.read('approval', approval.id)!.taskId!
  assert.equal(app.store.read('taskCommand', task), undefined)
  await command({ type: 'task.assign', id: task, botId: 'planner' })
  await command({ type: 'task.run', id: task })
  await sim.advance(0)
  assert.ok(current().retry?.sourceRevision)
  await app.stop()
  await sim.advance(16_000)
  await app.restart({ slack: other })
  await sim.advance(0)
  assert.equal(current().history.length, 1)
  assert.equal(current().through, retry.sourceRevision)
  assert.equal(calls.length, 2)
  await app.restart({ slack })
  await sim.advance(0)
  assert.equal(current().history.length, 2)
  assert.equal(calls.length, 4)
  sim.step('An overdue chat handoff waited through startup until its owner returned')

  // Filter before choosing the two newest matching journal entries.
  // Otherwise two hidden commands would hide the intervening local report.
  interrupt()
  await dm('blocked', 'delegate Planner private-blocked')
  const next = await report('Eligible local report')
  await dm('later-one', 'delegate Planner private-later-one')
  await dm('later-two', 'delegate Planner private-later-two')
  await app.restart({ slack: other })
  await sim.advance(15_000)
  const { checks } = await inspect(review.id)
  assert.equal(checks.length, 3)
  assert.equal(checks[0]?.reason, 'event')
  assert.deepEqual(checks[0]?.triggeredBy, next)
  assert.equal(current().through, checks[0]?.sourceRevision)
  assert.equal(calls.length, 6)
  await app.restart()
  await sim.advance(0)
  assert.equal(current().history.length, 3)
  assert.equal(calls.length, 6)
  sim.step('Two newer hidden reports did not displace eligible work or advance its cursor')
  await app.stop()
}

async function manualSlackBrief(sim: Simulation) {
  const slack = {
    teamId: 'TTEAM',
    appId: 'AAPP',
    ownerId: 'UOWNER',
    send: () => assert.fail('Unexpected Slack send'),
  }
  const app = await sim.boot({ slack })
  const { create, command, rule, inspect } = owner(sim, app)
  const review = await create('Follow up', { kind: 'event', event: 'discussion.completed' })
  const ts = '1731000000.010000'
  await app.agent.slackInbox.receive({
    teamId: slack.teamId,
    appId: slack.appId,
    channelId: 'CTEAM',
    threadTs: ts,
    messageTs: ts,
    eventId: 'E1',
    sender: 'human',
    senderId: 'UMAYA',
    text: 'Review December.',
  })
  const request = app.store.list('slackRequest')[0]!
  app.store.db.exec(`CREATE TEMP TRIGGER interrupt AFTER INSERT ON events
    WHEN NEW.type='schedule.checked' BEGIN SELECT RAISE(ABORT,'private-storage-error'); END`)
  await command({
    type: 'discussion.delegate',
    id: 'brief-' + request.id,
    create: { title: 'Review the report', body: 'Check local evidence.' },
    coordinator: app.store.read('bot', 'piteser')!,
    specialists: [app.store.read('bot', 'reviewer')!],
  })
  await sim.advance(0)
  const retry = rule(review.id).retry!
  assert.ok(retry.sourceRevision)
  await app.restart({ slack: { ...slack, teamId: 'TOTHER' } })
  await sim.advance(retry.retryAt - sim.now())
  assert.equal(rule(review.id).through, review.through)
  assert.deepEqual(rule(review.id).history, [])
  assert.deepEqual(app.store.list('question'), [])
  await app.restart({ slack })
  const { checks } = await inspect(review.id)
  assert.equal(checks.length, 1)
  assert.equal(checks[0]?.sourceRevision, retry.sourceRevision)
  assert.deepEqual(checks[0]?.triggeredBy, { kind: 'slack', id: request.id })
  sim.step('A manual Board brief could only prepare a follow-up under its originating installation')
  await app.stop()
}

async function retained(sim: Simulation, count: number) {
  const app = await sim.boot()
  const { create, report, rule, inspect, work, start } = owner(sim, app)
  const schedule = await create('Report review', reports)
  const source = await report('private-first')
  const first = rule(schedule.id).history[0]!
  const draft = { kind: 'question', id: first.questionId! } as const
  assert.equal(first.outcome, 'prepared')
  assert.ok(first.sourceRevision)
  const occurrence = {
    id: schedule.id,
    version: schedule.version,
    at: first.at,
    sequence: first.sequence,
    reason: 'event',
    sourceRevision: first.sourceRevision,
  }
  assert.deepEqual(app.store.read('question', draft.id)?.scheduleOrigin, occurrence)
  let last: WorkRef | undefined
  for (let i = 0; i < count; i++) last = await report('private-later-' + i)
  await app.restart()
  const before = rule(schedule.id)
  assert.equal(before.history.length, Math.min(count + 1, 12))
  assert.equal(
    before.history.filter((entry) => entry.outcome === 'prepared').length,
    count < 12 ? 1 : 0,
  )
  assert.equal(
    before.history.filter((entry) => entry.outcome === 'pending').length,
    Math.min(count, 12),
  )
  assert.deepEqual(app.store.read('question', draft.id)?.scheduleOrigin, occurrence)
  assert.equal((await work(source)).related?.[0]?.id, draft.id)
  const brief = await work(draft)
  assert.equal(brief.related?.[0]?.id, source.id)
  assert.equal(brief.intake !== undefined, count < 12)
  assert.deepEqual(brief.automation, { kind: 'schedule', id: schedule.id })
  if (last) assert.equal((await work(last)).related, undefined)
  const post = await start(draft.id)
  assert.deepEqual(post.scheduleOrigin, { ...occurrence, automatic: false })
  await app.restart()
  assert.equal(app.store.list('question').length, 0)
  const assignment = await work(draft)
  assert.equal(assignment.id, post.id)
  assert.deepEqual(assignment.automation, brief.automation)
  assert.equal(assignment.related?.[0]?.id, source.id)
  assert.equal(assignment.related?.[0]?.relation, 'trigger')
  assert.equal((await work(source)).related?.[0]?.id, post.id)
  if (last) assert.equal((await work(last)).related, undefined)
  const { checks } = await inspect(schedule.id)
  assert.equal(checks.filter((check) => check.work).length, count < 12 ? 1 : 0)
  assert.ok(checks.every((check) => check.outcome !== 'pending' || !check.work))
  sim.step('Only the originating report owned the draft and the reviewed run', { later: count })
  await app.stop()
}

async function deletedSource(sim: Simulation) {
  const app = await sim.boot()
  const { create, command, rule, start, work, inspect } = owner(sim, app)
  const schedule = await create('Board review', { kind: 'event', event: 'discussion.completed' })
  const source = { kind: 'discussion', id: 'original' } as const
  const createPost = (title: string) =>
    command({ type: 'discussion.create', id: source.id, title, body: 'private-details' })
  await createPost('First post')
  await command({
    type: 'discussion.start',
    id: source.id,
    participants: [{ provider: 'cod', model: 'test', name: 'Planner', role: 'Plan' }],
  })
  await sim.advance(0)
  const receipt = rule(schedule.id).history[0]!
  const draft = { kind: 'question', id: receipt.questionId! } as const
  assert.equal((await work(draft)).related?.[0]?.id, source.id)
  await command({ type: 'discussion.delete', id: source.id })
  await createPost('Unrelated replacement')
  assert.equal((await inspect(schedule.id)).checks[0]?.triggeredBy, undefined)
  assert.equal((await work(draft)).related, undefined)
  await command({ type: 'schedule.delete', id: schedule.id, expected: schedule.version })
  await app.restart()
  const post = await start(draft.id)
  assert.equal(post.scheduleOrigin?.id, schedule.id)
  assert.equal(post.scheduleOrigin?.sourceRevision, receipt.sourceRevision)
  assert.equal((await work(draft)).related, undefined)
  assert.equal((await work(source)).related, undefined)
  sim.step('Source deletion and ID reuse detached the original trigger before review')
  await app.stop()
}

export default scenario('schedule-recovery', async (sim) => {
  await concurrent(sim)
  await storageOutage(sim)
  await calendar(sim)
  await revoke(sim)
  await accountChanges(sim)
  await manualSlackBrief(sim)
  for (const count of [0, 11, 12, 13]) await retained(sim, count)
  await deletedSource(sim)
})
