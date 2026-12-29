import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Agent, Store } from '@piteser/agent'
import { command, nextScheduleAt, type Command, type ScheduleTrigger } from '@piteser/core'

const clock = {
  kind: 'time',
  cadence: 'daily',
  weekday: 1,
  timeZone: 'Asia/Bangkok',
  at: '09:00',
} as const
const before = Date.parse('2026-12-28T01:59:00Z')
const job = {
  title: 'Review issues',
  brief: 'Review the first result.',
  finish: 'Share a private recommendation.',
  inputs: ['Version'],
  specialistIds: ['planner'],
}
const user = 'device'
async function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'piteser-schedule-'))
  let calls = 0
  const open = () =>
    new Agent(
      new Store(dir),
      {
        providers: () => [
          { id: 'cod', available: true, label: 'Test', defaultModel: 'test', models: ['test'] },
        ],
        async *generate() {
          calls++
          yield 'test'
        },
      },
      {
        connections: [],
        lookup: async () => {
          calls++
          return []
        },
      },
    )
  let agent = open()
  t.after(async () => {
    await agent.close()
    rmSync(dir, { recursive: true, force: true })
    assert.equal(calls, 0)
  })
  const send = (cmd: Command) => agent.dispatch(randomUUID(), cmd, 'web', user)
  const state = () => agent.snapshot()
  await send({ type: 'workflow.create', definition: job })
  const workflow = state().workflows![0]!
  const create = (trigger: ScheduleTrigger = clock) => ({
    type: 'schedule.create' as const,
    workflowId: workflow.id,
    workflowVersion: workflow.version,
    trigger,
  })
  const schedule = () => state().schedules![0]!
  const ref = () => ({ id: schedule().id, expected: schedule().version })
  const withdraw = async () => {
    const q = state().questions![0]!
    await send({ type: 'question.withdraw', id: q.id, expected: q.version })
  }
  return {
    create,
    send,
    state,
    schedule,
    ref,
    withdraw,
    workflow,
    agent: () => agent,
    restart: async () => {
      await agent.close()
      agent = open()
    },
  }
}

test('wall-clock schedules honor zones, weekday boundaries and both DST transitions', () => {
  const next = (trigger: ScheduleTrigger, at: string) =>
    new Date(nextScheduleAt(trigger, Date.parse(at))!).toISOString()
  assert.equal(
    next({ ...clock, cadence: 'weekdays' }, '2027-01-01T02:00:00Z'),
    '2027-01-04T02:00:00.000Z',
  )
  assert.equal(
    next({ ...clock, cadence: 'weekly' }, '2026-12-28T02:00:00Z'),
    '2027-01-04T02:00:00.000Z',
  )
  const zone = { ...clock, timeZone: 'America/New_York' }
  assert.equal(next({ ...zone, at: '02:30' }, '2026-03-08T00:00:00Z'), '2026-03-09T06:30:00.000Z')
  assert.equal(next({ ...zone, at: '01:30' }, '2026-11-01T04:00:00Z'), '2026-11-01T05:30:00.000Z')
  assert.equal(next({ ...zone, at: '01:30' }, '2026-11-01T05:30:00Z'), '2026-11-02T06:30:00.000Z')
})

test('one reminder per draft, one recovery after offline days, no replays or calls before review', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: before })
  const { send, schedule, state, create, restart, withdraw, ref, agent } = await setup(t)
  for (const source of ['slack', 'telegram', 'web'] as const)
    await assert.rejects(agent().dispatch(randomUUID(), create(), source), { status: 403 })
  assert.equal(
    command.safeParse({ ...create(), trigger: { ...clock, timeZone: 'Not/AZone' } }).success,
    false,
  )
  assert.equal(command.safeParse({ ...create(), autoApprove: true }).success, false)
  await send(create())
  await assert.rejects(send(create()), { status: 409 })
  await assert.rejects(send(create({ ...clock, weekday: 4 })), { status: 409 })
  assert.equal(schedule().nextAt, before + 60000)
  t.mock.timers.tick(60000)
  const item = state().questions![0]!
  assert.equal(item.scheduleId, schedule().id)
  assert.deepEqual(item.answers, [''])
  assert.equal(schedule().history[0]?.outcome, 'prepared')
  await send({ type: 'schedule.prepare', ...ref() })
  assert.equal(schedule().history[0]?.outcome, 'pending')
  assert.deepEqual(state().questions, [item])
  await withdraw()
  t.mock.timers.setTime(before + 4 * 86400000 + 61000)
  await restart()
  assert.equal(schedule().history[0]?.reason, 'catchup')
  assert.equal(state().questions?.length, 1)
  const history = schedule().history
  await restart()
  assert.deepEqual(schedule().history, history)
  assert.equal(state().questions?.length, 1)
  const original = ref()
  await send({ type: 'schedule.set', ...original, enabled: false })
  await assert.rejects(send({ type: 'schedule.set', ...original, enabled: true }), { status: 409 })
  await withdraw()
  await restart()
  t.mock.timers.tick(86400000)
  assert.deepEqual(state().questions, [])
  assert.equal(schedule().nextAt, undefined)
  await send({ ...create({ ...clock, cadence: 'weekly' }), type: 'schedule.edit', ...ref() })
  assert.equal(schedule().enabled, false)
  await send({ type: 'schedule.set', ...ref(), enabled: true })
  assert.ok(schedule().nextAt! > Date.now())
  await send({ type: 'schedule.delete', ...ref() })
  assert.deepEqual(state().schedules, [])
})

test('journal triggers respect the project, pause cursor, history cap and workflow version', async (t) => {
  const { send, schedule, state, create, restart, withdraw, ref, agent, workflow } = await setup(t)
  const event = { kind: 'event', event: 'task.reported' } as const
  const reported = async (project?: 'nep2') => {
    agent().store.commit(null, {
      type: 'task.reported',
      task: {
        id: randomUUID(),
        createdAt: Date.now(),
        title: 'secret task title',
        done: false,
        project,
      },
    })
    await Promise.resolve()
  }
  await reported()
  await send(create(event))
  await reported('nep2')
  assert.equal(schedule().history.length, 0)
  await reported()
  assert.equal(schedule().history[0]?.reason, 'event')
  assert.doesNotMatch(JSON.stringify(state().questions), /secret task title/)
  await withdraw()
  await restart()
  assert.equal(state().questions?.length, 0)
  await send({ type: 'schedule.set', ...ref(), enabled: false })
  await reported()
  await send({ type: 'schedule.set', ...ref(), enabled: true })
  await restart()
  assert.equal(state().questions?.length, 0)
  for (let i = 0; i < 16; i++) await reported()
  assert.equal(schedule().history.length, 12)
  assert.equal(state().questions?.length, 1)
  await send({
    type: 'workflow.edit',
    id: workflow.id,
    expected: workflow.version,
    definition: { ...job, title: 'Changed' },
  })
  assert.equal(schedule().blocked, true)
  assert.equal(schedule().enabled, false)
  assert.equal(state().questions?.length, 0)
  await assert.rejects(send({ type: 'schedule.set', ...ref(), enabled: true }), { status: 409 })
})

test('manual Board events exclude workflow output and inbound Slack activity', async (t) => {
  const { send, agent, state, create } = await setup(t)
  await send(create({ kind: 'event', event: 'discussion.completed' }))
  async function finish(metadata: { fromSlack?: true; workflowId?: string }) {
    agent().store.commit(null, {
      type: 'discussion.completed',
      discussion: {
        ...metadata,
        id: randomUUID(),
        title: 'test',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        body: 'message',
        preview: 'message',
        vote: 0,
        comments: [],
        commentCount: 0,
        running: false,
      },
    })
    await Promise.resolve()
  }
  await finish({ fromSlack: true })
  await finish({ workflowId: 'demo' })
  assert.deepEqual(state().questions, [])
  await finish({})
  assert.equal(state().questions?.length, 1)
})
