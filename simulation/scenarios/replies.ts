import assert from 'node:assert/strict'
import type { Command } from '@piteser/core'
import { activityResult } from '@piteser/core/operations/activity'
import { intakeResult, type IntakeRef } from '@piteser/core/operations/intake'
import {
  replyPageSize,
  workPageSize,
  workResult,
  type WorkQuery,
} from '@piteser/core/operations/work'
import { createChannelHandler, stableId } from '../../apps/bot/src/channels/handler.ts'
import { scenario } from '../harness.ts'

export default scenario('replies', async (sim) => {
  const app = await sim.boot({
    channels: { telegram: true, slack: true },
    models: {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate({ prompt }) {
        yield prompt === 'Propose a task'
          ? '{"piteser":{"kind":"task","title":"Review the totals"}}'
          : 'Local response'
      },
    },
  })
  let command = 0
  const dispatch = (input: Command) =>
    app.agent.dispatch('replies-' + ++command, input, 'web', 'paired')
  async function work(input: WorkQuery = {}) {
    const result = await app.read('work', workResult, { replyOffset: 0, ...input })
    assert.ok(result.replies)
    return { ...result, replies: result.replies }
  }
  async function inspect(focus: IntakeRef) {
    const result = await app.read('intake', intakeResult, { focus })
    assert.equal(result.view, 'source')
    return result.detail
  }
  const account = ['owner'] as const
  const conversation = ['dm', 'private'] as const
  const channels = ['telegram', 'slack'] as const
  const pending = new Set<string>()
  for (const source of channels) {
    const chat = { kind: 'thread', id: stableId(source, account, conversation) } as const
    async function dm(deliveryId: string, status: 'sent' | 'unknown' | 'failed') {
      await sim.advance(1)
      const entry = stableId(source, account, deliveryId)
      const message = { source, account, conversation, deliveryId, text: 'ask ' + deliveryId }
      const handle = createChannelHandler(app.agent)
      assert.ok(
        await handle(message, undefined, (observe) => {
          assert.ok(observe('sending'))
          assert.ok(observe(status))
          assert.equal(observe('sending'), false)
        }),
      )
      assert.equal(await handle(message, undefined, () => assert.fail('Retried a reply')), null)
      if (status !== 'sent') pending.add(entry)
      return { ...chat, entry }
    }
    const first = await dm('Status request', 'unknown')
    const failed = await dm('Follow up', 'failed')
    const proposal = await dm('Propose a task', 'unknown')
    const proposed = (await work({ source })).items[0]!
    assert.equal(proposed.status, 'review')
    assert.equal(proposed.delivery?.unknown, 2)
    assert.equal(proposed.delivery.failed, 1)
    assert.deepEqual(proposed.intake, proposal)
    const approval = app.store.list('approval').find((a) => a.threadId === chat.id)!
    await dispatch({ type: 'approval.decide', id: approval.id, approve: true })
    const task = (await inspect(proposal))?.work
    assert.equal(task?.kind, 'task')
    const handed = (await work({ lookup: task })).items[0]!
    assert.equal(handed.status, 'ready')
    assert.equal(handed.delivery?.unknown, 1)
    const check = (await inspect(proposal))?.assignment?.delivery?.check
    assert.ok(check?.revision)
    assert.deepEqual(handed.delivery.check, { ...proposal, revision: check.revision })
    await dm('Second failure', 'failed')
    const sent = await dm('Thanks', 'sent')
    const focused = await work({ lookup: chat })
    const item = focused.items[0]!
    assert.equal(item.status, 'blocked')
    assert.deepEqual(item.intake, sent)
    const revision = focused.replies.rows[0]!.revision
    assert.ok(revision)
    assert.deepEqual(item.delivery?.check, { ...first, revision })
    assert.deepEqual([item.delivery.unknown, item.delivery.failed, item.delivery.sent], [1, 2, 1])
    for (const [ref, status] of [
      [first, 'unknown'],
      [failed, 'failed'],
      [sent, 'sent'],
    ] as const) {
      const detail = await inspect(ref)
      assert.deepEqual(detail?.work, chat)
      const delivery = detail?.assignment?.delivery
      assert.equal(delivery?.[status], 1)
      assert.equal(delivery.unknown + delivery.failed + delivery.sent, 1)
    }
    assert.equal(focused.replies.total, 3)
    assert.equal((await work({ source })).replies.total, 4)
    sim.step('Only the proposed reply moved to the approved task', source)
  }

  await sim.advance(1)
  for (let i = 0; i < workPageSize; i++)
    await dispatch({ type: 'task.create', title: 'Unrelated task ' + i })
  await app.restart()
  const top = await work()
  assert.ok(top.items.every((item) => !item.delivery))
  assert.equal(top.replies.total, pending.size)
  assert.deepEqual(
    [top.replies.counts.unknown, top.replies.counts.failed, top.replies.counts.sent],
    [4, 4, 2],
  )
  assert.deepEqual((await work({ offset: workPageSize })).replies, top.replies)
  assert.deepEqual((await work({ offset: workPageSize * 2 })).replies, top.replies)
  assert.equal((await work({ search: 'unrelated' })).replies.total, 0)
  const next = await work({ replyOffset: replyPageSize })
  assert.equal(next.replies.offset, replyPageSize)
  for (const row of [...top.replies.rows, ...next.replies.rows]) {
    assert.equal(row.intake.kind, 'thread')
    assert.ok(pending.delete(row.intake.entry))
    const detail = await inspect(row.intake)
    assert.deepEqual(detail?.work, row.work)
    assert.equal(detail.item.status, row.status)
    assert.equal(row.destination, detail.item.source + '-dm')
    const trace = await app.read('activity', activityResult, {
      stage: 'delivery',
      work: row.work,
      attempt: row.intake.entry,
    })
    assert.deepEqual(
      trace.entries.map(({ type }) => type),
      ['delivery.' + row.status, 'delivery.sending'],
    )
    assert.equal(trace.entries[0]!.revision, row.revision)
    assert.deepEqual(trace.selected?.intake, row.intake)
    assert.equal(trace.selected.delivery?.[row.status], 1)
  }
  assert.equal(pending.size, 0)
  assert.deepEqual((await work()).replies, top.replies)
  sim.step('All eight attempts remain linked across both independent page boundaries')

  const telegram = stableId('telegram', account, conversation)
  const task = top.replies.rows.find(
    (row) => row.work.kind === 'task' && row.destination === 'telegram-dm',
  )!
  assert.equal(task.intake.kind, 'thread')
  const attempt = {
    stage: 'delivery',
    work: { kind: 'thread', id: telegram },
    attempt: task.intake.entry,
  } as const
  await app.post('activity', { stage: 'delivery', attempt: attempt.attempt }, 400)
  await app.post('activity', { ...attempt, stage: 'execution' }, 400)
  const wrong = await app.read('activity', activityResult, attempt)
  assert.equal(wrong.selected, null)
  assert.deepEqual(wrong.entries, [])
  await dispatch({ type: 'task.delete', id: task.work.id })
  await app.restart()
  assert.deepEqual((await inspect(task.intake))?.work, { kind: 'thread', id: telegram })
  assert.deepEqual(
    (await app.read('activity', activityResult, attempt)).selected?.intake,
    task.intake,
  )
  assert.equal((await work()).replies.total, 8)
  await dispatch({ type: 'thread.delete', id: telegram })
  await app.restart()
  assert.equal(await inspect(task.intake), null)
  const remaining = (await work({ replyOffset: replyPageSize })).replies
  assert.equal(remaining.offset, 0)
  assert.equal(remaining.total, 4)
  assert.ok(remaining.rows.every((row) => row.destination === 'slack-dm'))
  assert.equal(app.store.list('directReply').length, 5)
  sim.step('Deleting a task preserves its reply and deleting its source removes only that chat')
  await createChannelHandler(app.agent)(
    { source: 'telegram', account, conversation, deliveryId: 'new', text: 'ask Start over' },
    undefined,
    (observe) => {
      assert.ok(observe('sending'))
      assert.ok(observe('sent'))
    },
  )
  await app.restart()
  const stale = await app.read('activity', activityResult, attempt)
  assert.equal(stale.selected, null)
  assert.deepEqual(stale.entries, [])
  assert.equal((await work({ source: 'telegram' })).replies.total, 0)
  sim.step('A stale trace cannot resolve to a newer attempt in the same conversation')
})
