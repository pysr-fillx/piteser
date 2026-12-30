import assert from 'node:assert/strict'
import { activityResult } from '@piteser/core/operations/activity'
import { intakeResult, type IntakeRef } from '@piteser/core/operations/intake'
import { workResult, type WorkRef } from '@piteser/core/operations/work'
import { createChannelHandler } from '../../apps/bot/src/channels/handler.ts'
import { slackMessages } from '../../apps/bot/src/channels/slack.ts'
import { createTelegramChannel } from '../../apps/bot/src/channels/telegram.ts'
import { identity, message } from '../../demo/fixture.ts'
import { makeRouter } from '../../packages/slack/src/router.ts'
import { scenario } from '../harness.ts'

export default scenario('command-intake', async (sim) => {
  const account = { ...identity, send: () => assert.fail('Unexpected public delivery') }
  const app = await sim.boot({ slack: account, channels: { slack: true, telegram: true } })
  const commands = ['/TaSk   Review totals', 'delegate @PLANNER Review totals'] as const
  const connect = () =>
    makeRouter(identity, slackMessages(createChannelHandler(app.agent)), (_, tracked) => {
      assert.equal(tracked, false)
    })
  const slack = connect()
  const dm = (index: number, text: string) =>
    message(
      { text, thread_ts: '1731000000.018999' },
      { event_id: String(index + 81), token: 'PRIVATE_TOKEN' },
    )
  assert.equal(await slack(message({ user: 'UOTHER', text: 'task Untrusted' })), 'ignored')
  for (const [index, text] of commands.entries()) {
    const envelope = dm(index, text)
    assert.equal(await slack(envelope), 'sent')
    assert.equal(await slack(envelope), 'duplicate')
  }

  const ownerId = 900601
  const telegramDM = (index: number, text: string, changes = {}) => ({
    update_id: index + 81,
    message: {
      message_id: index + 10,
      message_thread_id: 700101,
      chat: { id: ownerId, type: 'private' },
      from: { id: ownerId, is_bot: false },
      text,
      ...changes,
    },
  })
  const batch = [
    telegramDM(-2, 'task Untrusted', { from: { id: 501, is_bot: false } }),
    telegramDM(-1, 'task Forwarded', { forward_origin: {} }),
    ...commands.flatMap((text, index) => [telegramDM(index, text), telegramDM(index, text)]),
  ]
  async function telegram(botId: number, updates: typeof batch) {
    const drained = Promise.withResolvers<void>()
    let polled = false
    let replies = 0
    const channel = createTelegramChannel(
      { botToken: botId + ':PRIVATE_TOKEN', ownerId },
      createChannelHandler(app.agent),
      {
        report: (problem) => drained.reject(new Error(problem)),
        async fetchImpl(url, init) {
          const path = new URL(url instanceof Request ? url.url : url).pathname
          if (path.endsWith('/getMe'))
            return Response.json({ ok: true, result: { id: botId, is_bot: true } })
          if (path.endsWith('/sendMessage')) {
            replies++
            return Response.json({ ok: true, result: {} })
          }
          assert.ok(path.endsWith('/getUpdates'))
          if (!polled) {
            polled = true
            return Response.json({ ok: true, result: updates })
          }
          drained.resolve()
          return new Promise((_, reject) =>
            init?.signal?.addEventListener('abort', () => reject(new Error('Stopped')), {
              once: true,
            }),
          )
        },
      },
    )
    await channel.start()
    try {
      await drained.promise
    } finally {
      await channel.stop()
    }
    return replies
  }
  assert.equal(await telegram(800123, batch), 2)
  assert.equal(app.store.list('task').length, 4)
  assert.equal(app.store.list('thread').length, 0)
  assert.equal(app.store.list('directReply').length, 0)
  const receipts = app.store.list('taskCommand')
  assert.equal(receipts.length, 4)
  assert.equal(new Set(receipts.map((row) => row.requestId)).size, 4)
  assert.equal(new Set(receipts.map((row) => row.threadId)).size, 2)
  assert.doesNotMatch(
    JSON.stringify(receipts),
    /Review totals|PRIVATE_TOKEN|UOWNER|TTEST|DDM|1731000000\.018999/,
  )
  const feed = async (source: 'slack' | 'telegram') => {
    const result = await app.read('intake', intakeResult, { source, role: 'command' })
    assert.equal(result.view, 'feed')
    return result.entries
  }
  const detail = async (focus: IntakeRef) => {
    const result = await app.read('intake', intakeResult, { focus })
    assert.equal(result.view, 'source')
    return result.detail
  }
  const work = async (lookup: WorkRef) => (await app.read('work', workResult, { lookup })).items[0]
  const history = (work: WorkRef) => app.read('activity', activityResult, { work })
  const selected = []
  for (const source of ['slack', 'telegram'] as const) {
    const arrivals = await feed(source)
    assert.equal(arrivals.length, 2)
    for (const { ref } of arrivals) {
      assert.equal(ref.kind, 'command')
      const record = await detail(ref)
      assert.ok(record?.work)
      assert.equal(record.origin.kind, 'command')
      const delegated = record.origin.command === 'delegate'
      assert.equal(
        record.message,
        delegated ? 'delegate Planner Review totals' : 'task Review totals',
      )
      assert.equal(record.origin.botId, delegated ? 'planner' : undefined)
      assert.equal(record.origin.requestId, ref.entry)
      assert.equal(record.origin.threadId, ref.id)
      assert.equal(record.work.kind, 'task')
      assert.equal(record.context.total, 2)
      assert.ok(
        record.context.entries.every((row) => row.ref.id === ref.id && row.source === source),
      )
      const item = await work(record.work)
      assert.equal(item?.source, source)
      assert.deepEqual(item.intake, ref)
      assert.equal(item.delivery, undefined)
      const trace = await history(record.work)
      assert.equal(trace.summary.calls, delegated ? 1 : 0)
      assert.deepEqual(trace.selected?.intake, ref)
      assert.ok(trace.entries.some((entry) => entry.type === 'task.created'))
      for (const event of trace.entries) {
        assert.equal(event.source, source)
        assert.deepEqual(event.intake, ref)
      }
      assert.doesNotMatch(JSON.stringify(trace), /Review totals/)
      assert.doesNotMatch(
        JSON.stringify([record, item, trace]),
        /accountKey|PRIVATE_TOKEN|UOWNER|TTEST|DDM|1731000000\.018999/,
      )
      selected.push({ source, ref, work: record.work, record, delegated })
    }
  }
  assert.equal(new Set(selected.map((item) => item.work.id)).size, 4)
  const direct = selected.find((item) => !item.delegated && item.source === 'slack')!
  const delegated = selected.find((item) => item.delegated && item.source === 'telegram')!
  assert.equal(await detail({ ...direct.ref, entry: delegated.ref.entry }), null)
  sim.step('Four same-title commands own four isolated tasks with exact receipts and traces')

  await app.restart()
  assert.equal((await feed('telegram')).length, 0)
  assert.equal(await work(delegated.work), undefined)
  const run = { type: 'task.run', id: delegated.work.id }
  await app.send('/api/commands', { requestId: 'unbound', command: run }, 404)
  assert.equal(await telegram(800123, batch), 0)
  assert.equal(await connect()(dm(0, commands[0])), 'ignored')
  for (const item of selected) assert.deepEqual(await detail(item.ref), item.record)
  await app.send('/api/commands', {
    requestId: 'handoff',
    command: { type: 'task.assign', id: delegated.work.id, botId: 'reviewer' },
  })
  const updated = await detail(delegated.ref)
  assert.equal(updated?.assignment?.agents[0]?.id, 'reviewer')
  assert.deepEqual(updated?.origin, delegated.record.origin)
  assert.equal(updated?.message, delegated.record.message)
  sim.step('Restart, provider retries and reassignment preserve the original recipient')

  const revision = app.store.revision
  for (const field of ['appId', 'ownerId', 'teamId'] as const) {
    const original = account[field]
    account[field] = original + 'OTHER'
    assert.equal(await connect()(dm(99, 'tasks')), 'ignored')
    assert.equal((await feed('slack')).length, 0)
    assert.equal(await detail(direct.ref), null)
    assert.equal(await work(direct.work), undefined)
    assert.equal((await history(direct.work)).entries.length, 0)
    assert.equal(app.agent.snapshot().tasks.length, 2)
    account[field] = original
    assert.deepEqual(await detail(direct.ref), direct.record)
  }
  assert.equal(await telegram(800124, []), 0)
  await app.send('/api/commands', { requestId: 'rebound', command: run }, 404)
  assert.equal(
    await createChannelHandler(app.agent)({
      source: 'telegram',
      account: ['800123', String(ownerId)],
      conversation: [String(ownerId), 'main'],
      deliveryId: 'stale',
      text: 'tasks',
    }),
    null,
  )
  assert.equal(app.store.revision, revision)
  assert.equal(await detail(delegated.ref), null)
  assert.equal((await history(delegated.work)).selected, null)
  assert.equal(await telegram(800124, [telegramDM(1, 'task New installation')]), 1)
  assert.equal((await feed('telegram')).length, 1)
  assert.equal(await telegram(800123, []), 0)
  assert.deepEqual(await detail(delegated.ref), updated)
  sim.step('Changed account bindings hide old receipts, even on an unchanged journal')

  const prior = app.store.read('task', direct.work.id)!
  await app.send('/api/commands', {
    requestId: 'erase',
    command: { type: 'task.delete', id: prior.id },
  })
  assert.equal(await detail(direct.ref), null)
  assert.equal(app.store.read('taskCommand', prior.id), undefined)
  app.store.commit('slack:legacy', { type: 'task.created', task: prior })
  await app.restart()
  assert.equal(await connect()(dm(0, commands[0])), 'ignored')
  assert.equal(await detail(direct.ref), null)
  assert.equal((await feed('slack')).length, 1)
  const replacement = await work(direct.work)
  assert.equal(replacement?.source, 'task')
  assert.equal(replacement.intake, undefined)
  const trace = await history(direct.work)
  assert.equal(trace.entries.length, 1)
  assert.equal(trace.entries[0]?.intake, undefined)
  sim.step('Deleted command evidence stays gone after task ID reuse and redelivery')

  const handle = createChannelHandler(app.agent)
  const request = {
    source: 'slack',
    account: [identity.teamId, identity.appId, identity.ownerId],
    conversation: ['DDM', 'private-topic'],
    deliveryId: 'retry-command',
    text: '/delegate Planner Retry after interruption',
  } as const
  const before = app.store.revision
  app.store.db.exec(`
    CREATE TEMP TRIGGER fail_command AFTER INSERT ON entities
    WHEN NEW.kind='taskCommand' BEGIN SELECT RAISE(ABORT,'command write failed'); END
  `)
  try {
    await assert.rejects(handle(request), /command write failed/)
  } finally {
    app.store.db.exec('DROP TRIGGER fail_command')
  }
  assert.equal(app.store.revision, before)
  assert.equal((await feed('slack')).length, 1)
  assert.match((await handle(request)) ?? '', /Saved response/)
  assert.equal(await handle(request), null)
  const attempts = (await feed('slack')).filter(({ preview }) => preview.includes('Retry after'))
  assert.equal(attempts.length, 1)
  const retry = await detail(attempts[0]!.ref)
  assert.ok(retry?.work)
  assert.equal(retry.context.total, 1)
  assert.equal((await history(retry.work)).summary.calls, 1)
  await app.send('/api/commands', {
    requestId: 'private-task',
    command: { type: 'task.create', title: 'Local task', origin: receipts[0] },
  })
  const local = app.store.list('task').find((item) => item.title === 'Local task')!
  assert.equal((await work({ kind: 'task', id: local.id }))?.source, 'task')
  assert.equal(app.store.read('taskCommand', local.id), undefined)
  assert.equal((await feed('slack')).length, 2)
  sim.step(
    'A failed receipt rolls back the entire delegation and paired clients cannot supply provenance',
  )
})
