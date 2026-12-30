import assert from 'node:assert/strict'
import { privateScheduleTeam, type Command } from '@piteser/core'
import { automationsResult } from '@piteser/core/operations/automations'
import { intakeResult } from '@piteser/core/operations/intake'
import { workResult } from '@piteser/core/operations/work'
import { scenario } from '../harness.ts'

export default scenario('event-runs', async (sim) => {
  const app = await sim.boot()
  let n = 0
  const command = (command: Command) =>
    app.send('/api/commands', { requestId: 'event-' + ++n, command })
  await command({
    type: 'workflow.create',
    definition: {
      title: 'Review new reports',
      brief: 'Check the latest report against local evidence.',
      finish: 'Summarize discrepancies privately.',
      inputs: [],
      specialistIds: ['reviewer'],
    },
  })
  const job = app.store.list('workflow')[0]!
  await command({
    type: 'schedule.create',
    workflowId: job.id,
    workflowVersion: job.version,
    trigger: { kind: 'event', event: 'task.reported' },
    privateRun: privateScheduleTeam(job, app.agent.snapshot())!,
  })
  const schedule = () => app.store.list('schedule')[0]!
  const focus = { kind: 'schedule' as const, id: schedule().id }
  async function checks() {
    const { selected } = await app.read('automations', automationsResult, { focus })
    assert.equal(selected?.kind, 'schedule')
    return selected.checks
  }
  async function report(title: string) {
    await command({ type: 'task.delegate', title, botId: 'planner' })
    await sim.advance(0)
    const task = app.store.list('task').find((task) => task.title === title)!
    return { kind: 'task' as const, id: task.id }
  }

  const source = await report('Check delayed invoices')
  const [receipt] = await checks()
  assert.ok(receipt?.work)
  assert.equal(receipt.reason, 'event')
  assert.equal(receipt.outcome, 'started')
  assert.deepEqual(receipt.triggeredBy, source)
  const result = { kind: 'discussion' as const, id: receipt.work.id }
  const intake = { ...focus, entry: receipt.entry }
  const details = await app.read('intake', intakeResult, { focus: intake })
  assert.equal(details.view, 'source')
  assert.deepEqual(details.detail?.work, result)
  assert.deepEqual(details.detail?.triggeredBy, source)
  const work = async (lookup: typeof source | typeof result) =>
    (await app.read('work', workResult, { lookup })).items[0]!
  const followup = await work(result)
  assert.equal(followup.status, 'completed')
  assert.deepEqual(followup.intake, intake)
  assert.equal(followup.related?.[0]?.id, source.id)
  assert.equal(followup.related?.[0]?.relation, 'trigger')
  const original = await work(source)
  assert.equal(original.related?.[0]?.id, result.id)
  assert.equal(original.related?.[0]?.relation, 'followup')
  sim.step('One report led to one private review with links in both directions')

  await app.restart()
  assert.equal((await checks()).length, 1)
  assert.equal(app.store.list('discussion').length, 1)
  const enable = (enabled: boolean) =>
    command({ type: 'schedule.set', id: focus.id, expected: schedule().version, enabled })
  await enable(false)
  await report('Published during pause')
  await enable(true)
  await sim.advance(0)
  assert.equal((await checks()).length, 1)
  const next = await report('Published after resuming')
  const newest = await checks()
  assert.equal(newest.length, 2)
  assert.deepEqual(newest[0]?.triggeredBy, next)
  assert.deepEqual(newest[1]?.triggeredBy, source)
  assert.equal(app.store.list('discussion').length, 2)
  sim.step('Restarts and resuming a paused rule did not replay older reports')

  await command({ type: 'task.delete', id: source.id })
  const previous = await work(result)
  assert.equal(previous.related, undefined)
  assert.deepEqual(previous.intake, intake)
  assert.equal((await checks())[1]?.triggeredBy, undefined)
  assert.equal((await work(next)).related?.[0]?.id, newest[0]?.work?.id)
  sim.step('Removing one task detached just its trigger while preserving its private review')
})
