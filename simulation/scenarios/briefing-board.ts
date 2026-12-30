import assert from 'node:assert/strict'
import { brief } from '@piteser/core'
import { decisionWork, matchesWork, workBoard, workResult } from '@piteser/core/operations/work'
import { factory } from '../../demo/operations/factory.ts'
import { investigations } from '../../demo/operations/requests.ts'
import { scenario } from '../harness.ts'

// Exercise the decision links in Briefing and the lanes in Work.
// Newer, unrelated work must not bury an ambiguous delivery.
export default scenario('briefing-board', async (sim) => {
  const host = factory()
  const app = await sim.boot(host.config)
  const receive = host.connect(app.agent)
  const first = sim.choose(investigations)
  const second = sim.choose(investigations.filter((sample) => sample.channel !== first.channel))
  const third = investigations.find((sample) => sample !== first && sample !== second)!
  const root = await receive(first, 'opener')
  const uncertain = await receive(first, 'reply')
  const failed = await receive(second, 'opener')
  for (const [id, outcome] of [
    [uncertain, 'unknown'],
    [failed, 'failed'],
  ] as const) {
    await sim.advance(100)
    host.delivery(outcome)
    const { version } = app.store.read('slackRequest', id)!
    await app.send('/api/commands', {
      requestId: 'send-' + outcome,
      command: { type: 'slack.reply', id, version, text: 'Synthetic reply' },
    })
  }
  await sim.advance(100)
  const recent = await receive(third, 'opener')
  await app.send('/api/commands', {
    requestId: 'task',
    command: { type: 'task.create', title: 'Review the receipt' },
  })
  const inspect = async () => {
    const inbox = brief(app.agent.snapshot(), sim.now())
    const decision = inbox.decisions[0]!
    assert.equal(decision.value.id, uncertain)
    const pointer = decisionWork(decision)
    assert.deepEqual(pointer, { kind: 'slack', id: uncertain })
    const { items } = await app.read('work', workResult, { timeline: true })
    const before = items.map((row) => row.id)
    const board = workBoard(items)
    const { attention } = board
    assert.deepEqual(
      board.ready.map((row) => row.title),
      ['Review the receipt'],
    )
    assert.deepEqual(
      Object.values(board)
        .flat()
        .map((row) => row.id)
        .sort(),
      [...before].sort(),
    )
    assert.deepEqual(
      attention.map((row) => row.id),
      [root, failed, recent],
    )
    assert.deepEqual(
      items.map((row) => row.id),
      before,
    )
    assert.equal(items.find((row) => row.source === 'slack')?.id, recent)
    const record = attention[0]!
    assert.ok(matchesWork(record, pointer))
    assert.ok(matchesWork(record, { kind: 'discussion', id: 'brief-' + uncertain }))
    const opened = await app.read('work', workResult, { lookup: pointer, timeline: true })
    assert.deepEqual(opened.items, [record])
    assert.equal(record.review?.id, uncertain)
    assert.equal(record.delivery?.unknown, 1)
    assert.equal(host.outbound.length, 2)
    sim.step('The briefing opens the first attention item without sending again', {
      statuses: attention.map((row) => row.status),
      unknown: record.delivery.unknown,
    })
  }
  await inspect()
  await app.restart()
  await inspect()
})
