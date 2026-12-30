import assert from 'node:assert/strict'
import {
  privateScheduleTeam,
  workflowDiscussionId,
  type Command,
  type ScheduleTrigger,
} from '@piteser/core'
import { activityResult } from '@piteser/core/operations/activity'
import { workResult } from '@piteser/core/operations/work'
import { automationsResult } from '@piteser/core/operations/automations'
import { intakeResult } from '@piteser/core/operations/intake'
import { scenario } from '../harness.ts'

export default scenario('private-runs', async (sim) => {
  let available = true
  let calls = 0
  const hold = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const scopes = { 'cashmine-engineer': { repos: ['private-snapshot'], aws: true } }
  const access: boolean[] = []
  const app = await sim.boot({
    models: {
      providers: () => [
        { id: 'cod', label: 'Local', available, models: ['test'], defaultModel: 'test' },
      ],
      async *generate(input) {
        assert.ok(input.boardRole)
        calls++
        if (calls === 1) {
          entered.resolve()
          await hold.promise
        }
        yield 'Private sample. No external delivery.'
      },
    },
    services: {
      connections: [],
      lookup: () => assert.fail('Unexpected external action'),
      specialists: {
        scopes,
        async read(_bot, _text, _signal, allowAws, _record, mode) {
          access.push(!!allowAws || !!mode)
          return 'Scoped local snapshot'
        },
      },
    },
    slack: {
      teamId: 'TFACTORY',
      appId: 'AAPP',
      ownerId: 'UOWNER',
      send: () => assert.fail('Private runs cannot publish to Slack'),
    },
  })
  let n = 0
  const command = (cmd: Command, status = 200) =>
    app.send('/api/commands', { requestId: 'automatic-' + ++n, command: cmd }, status)
  const definition = {
    title: 'Review daily report',
    brief: 'Check local snapshot totals.',
    finish: 'Flag changes privately.',
    inputs: [],
    specialistIds: ['cashmine-engineer'],
    project: 'cashmine' as const,
  }
  await command({ type: 'workflow.create', definition })
  const job = app.store.list('workflow')[0]!
  const privateRun = privateScheduleTeam(job, app.agent.snapshot())!
  assert.ok(privateRun)
  const config = { workflowId: job.id, workflowVersion: job.version, privateRun }
  const clock = (at: string): ScheduleTrigger => ({
    kind: 'time',
    cadence: 'daily',
    at,
    weekday: 1,
    timeZone: 'UTC',
  })
  const start = { type: 'schedule.create' as const, ...config, trigger: clock('02:01') }
  await command({ ...start, privateRun: { ...privateRun, repositories: [['other']] } }, 409)
  await command({
    type: 'workflow.create',
    definition: { ...definition, title: 'Needs an answer', inputs: ['Period'] },
  })
  const incomplete = app.store.list('workflow').find((item) => item.id !== job.id)!
  await command({ ...start, workflowId: incomplete.id, workflowVersion: incomplete.version }, 409)
  await assert.rejects(app.agent.dispatch('slack-only', start, 'slack'), /paired app/)
  assert.equal(app.store.list('schedule').length, 0)
  await command(start)
  const first = app.store.list('schedule')[0]!
  const read = () => app.store.read('schedule', first.id)!
  await command({ ...start, trigger: clock('02:02') })
  const second = app.store.list('schedule').find((rule) => rule.id !== first.id)!
  const focus = { kind: 'schedule' as const, id: first.id }
  const dashboard = await app.read('automations', automationsResult, { focus })
  assert.equal(dashboard.schedules.find((rule) => rule.id === first.id)?.automatic, true)
  assert.doesNotMatch(JSON.stringify(dashboard), /privateRunKey|private-snapshot/)
  sim.step('Only a paired device can pin an input-free research plan')

  try {
    await sim.advance(60000)
    assert.equal(read().history[0]?.outcome, 'started')
    await entered.promise
    assert.equal(app.store.list('question').length, 0)
    assert.equal(
      (await app.read('work', workResult, { source: 'schedule' })).items[0]?.status,
      'active',
    )
    await sim.advance(60000)
    assert.equal(app.store.read('schedule', second.id)!.history[0]?.outcome, 'running')
    assert.equal(calls, 1)
  } finally {
    hold.resolve()
  }
  await sim.advance(0)
  const id = workflowDiscussionId(read().history[0]!.questionId!)
  const work = { kind: 'discussion' as const, id }
  assert.equal(app.store.read('discussion', id)?.run?.status, 'completed')
  assert.deepEqual(access, [false])
  assert.equal(calls, 2)
  const outcome = await app.read('automations', automationsResult, { focus })
  assert.equal(outcome.selected?.kind, 'schedule')
  assert.equal(outcome.selected.checks[0]?.work?.id, id)
  const intake = await app.read('intake', intakeResult, {
    focus: { ...focus, entry: outcome.selected.checks[0]!.entry },
  })
  assert.equal(intake.view, 'source')
  assert.deepEqual(intake.detail?.work, work)
  assert.equal(intake.detail?.item.status, 'started')
  const activity = await app.read('activity', activityResult, { work })
  assert.equal(activity.summary.finished, 1)
  assert.equal(activity.selected?.source, 'schedule')
  await app.restart()
  assert.equal(read().history.length, 1)
  assert.equal(calls, 2)
  sim.step(
    'One clock started private work. The second skipped an overlap. A restart did not repeat either check.',
    { calls, access },
  )
  await command({ type: 'schedule.set', id: second.id, expected: second.version, enabled: false })

  const rollback = sim.choose(['discussion.created', 'discussion.started'])
  app.store.db.exec(`CREATE TEMP TRIGGER interrupt_run AFTER INSERT ON events
    WHEN NEW.type='${rollback}' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END`)
  const due = read().nextAt!
  await sim.advance(due - sim.now())
  assert.equal(read().nextAt, due)
  assert.equal(read().history.length, 1)
  assert.equal(calls, 2)
  app.store.db.exec('DROP TRIGGER interrupt_run')
  await sim.advance(60000)
  assert.equal(read().history.length, 2)
  assert.equal(read().history[0]?.outcome, 'started')
  assert.equal(calls, 4)
  sim.step('A failed commit left the wakeup eligible for exactly one retry', { rollback, calls })
  available = false
  await sim.advance(read().nextAt! - sim.now())
  assert.equal(read().history[0]?.outcome, 'prepared')
  assert.equal(read().history[0]?.deferred, 'model')
  assert.equal(app.store.list('question').length, 1)
  available = true
  await sim.advance(read().nextAt! - sim.now())
  assert.equal(read().history[0]?.outcome, 'pending')
  const pending = app.store.list('question')[0]!
  await command({ type: 'question.withdraw', id: pending.id, expected: pending.version })
  await command({ type: 'schedule.prepare', id: first.id, expected: read().version })
  assert.equal(read().history[0]?.reason, 'manual')
  assert.equal(read().history[0]?.outcome, 'prepared')
  assert.equal(calls, 4)
  sim.step('Unavailable models and manual checks leave a private draft for review')
  const checks = async () => {
    const { selected } = await app.read('automations', automationsResult, { focus })
    assert.equal(selected?.kind, 'schedule')
    return selected.checks.map((check) => check.entry)
  }
  const originalEntry = (await checks())[0]!
  let retained: string[] = []
  for (let i = 0; i < 13; i++) {
    await command({ type: 'schedule.prepare', id: first.id, expected: read().version })
    if (i === 11) retained = await checks()
  }
  const latest = await checks()
  assert.deepEqual(latest.slice(1), retained.slice(0, -1))
  assert.ok(!latest.includes(originalEntry) && !retained.includes(latest[0]!))
  const expired = await app.read('intake', intakeResult, {
    focus: { ...focus, entry: originalEntry },
  })
  assert.equal(expired.view, 'source')
  assert.ok(!expired.detail)
  assert.equal(read().history.length, 12)
  assert.ok(read().history.every((check) => check.outcome === 'pending'))
  const archived = (await app.read('work', workResult, { lookup: work })).items[0]!
  assert.equal(archived.source, 'schedule')
  assert.equal(archived.intake, undefined)
  assert.deepEqual(archived.automation, focus)
  assert.equal(
    archived.facts.find((f) => f.name === 'Trigger mode')?.value,
    'Automatic private run',
  )
  sim.step('Work stayed connected after its original check left the retained history')
  scopes['cashmine-engineer'].repos.push('added-snapshot')
  await app.restart()
  assert.ok(read().blocked && !read().enabled)
  assert.equal(read().history[0]?.outcome, 'unavailable')
  await command(
    { type: 'schedule.set', id: first.id, expected: read().version, enabled: true },
    409,
  )
  assert.equal(calls, 4)
  sim.step('A changed snapshot scope pauses automatic work even after restart')
})
