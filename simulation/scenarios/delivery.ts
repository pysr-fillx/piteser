import assert from 'node:assert/strict'
import { once } from 'node:events'
import { recordDirectReply, type DirectReply } from '@piteser/agent'
import { activityResult } from '@piteser/core/operations/activity'
import { intakeResult, type Arrival } from '@piteser/core/operations/intake'
import { toolsResult } from '@piteser/core/operations/tools'
import { workResult } from '@piteser/core/operations/work'
import { WebSocketServer, type WebSocket } from 'ws'
import { z } from 'zod'
import { createChannelHandler } from '../../apps/bot/src/channels/handler.ts'
import { createSlackChannel, slackMessages } from '../../apps/bot/src/channels/slack.ts'
import { createTelegramChannel } from '../../apps/bot/src/channels/telegram.ts'
import { auth, identity, message, settings } from '../../demo/fixture.ts'
import { makeRouter } from '../../packages/slack/src/router.ts'
import { scenario } from '../harness.ts'

const telegramPost = z.object({
  chat_id: z.int(),
  message_thread_id: z.int().optional(),
  reply_parameters: z.object({ message_id: z.int() }),
})

export default scenario('delivery', async (sim) => {
  const app = await sim.boot({ channels: { slack: true, telegram: true } })
  const reports: string[] = []
  const attempts: DirectReply[] = []
  const observeAttempt = () => {
    const receipt = app.store.list('directReply').find((item) => item.status === 'sending')
    if (receipt) attempts.push(receipt)
  }
  const turn = (index: number) => app.store.read('directReply', attempts[index]!.id)!
  const topic = sim.choose([101, 303, 502])
  const owner = { id: 601, type: 'private' }
  const incoming = (id: number, changes: object = {}) => ({
    update_id: id,
    message: {
      chat: owner,
      from: { id: owner.id, is_bot: false },
      message_id: id + 10,
      message_thread_id: topic,
      text: '/ask Check the last scheduled report',
      ...changes,
    },
  })
  const telegramBatch = [
    incoming(1, { chat: { id: -900, type: 'supergroup' } }),
    incoming(2, { from: { id: 900, is_bot: false } }),
    incoming(3, { forward_origin: {} }),
    incoming(4),
    incoming(4),
    incoming(5),
    incoming(6, { message_thread_id: topic + 1 }),
    incoming(7, { message_thread_id: undefined }),
  ]
  const destinations: Array<[number, number | undefined, number]> = []
  async function deliverTelegram() {
    const drained = Promise.withResolvers<void>()
    let initial = true
    const telegram = createTelegramChannel(
      { botToken: '123:fake', ownerId: owner.id },
      createChannelHandler(app.agent),
      {
        report: (problem) => reports.push(problem),
        async fetchImpl(url, init) {
          const call = new Request(url, init)
          if (call.url.endsWith('/getMe'))
            return Response.json({ ok: true, result: { id: 123, is_bot: true } })
          if (call.url.endsWith('/getUpdates')) {
            if (initial) {
              initial = false
              return Response.json({ ok: true, result: telegramBatch })
            }
            drained.resolve()
            return new Promise((_, reject) =>
              init?.signal?.addEventListener('abort', () => reject(new Error('Stopped')), {
                once: true,
              }),
            )
          }
          observeAttempt()
          const request = telegramPost.parse(await call.json())
          const replyTo = request.reply_parameters.message_id
          destinations.push([request.chat_id, request.message_thread_id, replyTo])
          if (replyTo === 15)
            return Response.json({ ok: false, description: 'PRIVATE rejection' }, { status: 403 })
          if (replyTo === 17) throw new Error('PRIVATE lost acknowledgment')
          return Response.json({
            ok: true,
            result: {
              chat: owner,
              message_id: replyTo + 100,
              reply_to_message: { message_id: replyTo },
              message_thread_id: replyTo === 16 ? topic : request.message_thread_id,
            },
          })
        },
      },
    )
    await telegram.start()
    try {
      await drained.promise
    } finally {
      await telegram.stop()
    }
  }
  await deliverTelegram()
  assert.deepEqual(destinations, [
    [601, topic, 14],
    [601, topic, 15],
    [601, topic + 1, 16],
    [601, undefined, 17],
  ])
  assert.equal(attempts.length, 4)
  assert.equal(turn(0).threadId, turn(1).threadId)
  assert.equal(new Set(attempts.map((item) => item.threadId)).size, 3)
  assert.deepEqual(
    attempts.map((_, i) => turn(i).status),
    ['sent', 'failed', 'unknown', 'unknown'],
  )
  assert.equal(reports.length, 3)
  sim.step('Telegram owner topics, a rejected reply, wrong topic and lost acknowledgment', topic)

  const envelope = (id: number, thread?: number) =>
    message(
      {
        ts: '1731000000.00000' + id,
        ...(thread ? { thread_ts: '1731000000.00000' + thread } : {}),
        text: 'ask Investigate yesterday’s worker backlog',
      },
      { event_id: 'EvDelivery' + id },
    )
  const posts: string[] = []
  // Run Bolt against an in-process workspace. The SDK receives real envelopes
  // and parses the scripted HTTP responses, including its own platform errors.
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  let socket: WebSocket | undefined
  server.on('connection', (connection) => {
    socket = connection
    connection.send(JSON.stringify({ type: 'hello', connection_info: { app_id: settings.appId } }))
  })
  let channel: Awaited<ReturnType<typeof createSlackChannel>> | undefined
  const ambiguous = sim.choose(['wrong thread', 'wrong channel', 'server error'])
  try {
    channel = await createSlackChannel(settings, createChannelHandler(app.agent), {
      report: (problem) => reports.push(problem),
      async fetchImpl(input, init) {
        const method = new URL(input).pathname.split('/').at(-1)
        if (method === 'auth.test')
          return Response.json(auth, {
            headers: { 'x-oauth-scopes': 'app_mentions:read,chat:write,im:history' },
          })
        if (method === 'apps.connections.open')
          return Response.json({ ok: true, url: 'ws://127.0.0.1:' + address.port })
        assert.equal(method, 'chat.postMessage')
        assert.ok(typeof init?.body === 'string')
        observeAttempt()
        const body = new URLSearchParams(init.body)
        const dm = body.get('channel')
        const root = body.get('thread_ts')
        posts.push(dm + '/' + root)
        if (posts.length === 2) return Response.json({ ok: false, error: 'missing_scope' })
        const ack = { ok: true, channel: dm, ts: '1731000001.000010', message: { thread_ts: root } }
        if (posts.length === 3) {
          if (ambiguous === 'wrong thread')
            return Response.json({ ...ack, message: { thread_ts: '1731000002.000010' } })
          if (ambiguous === 'wrong channel') return Response.json({ ...ack, channel: 'DOTHER' })
          return Response.json({ ok: false, error: 'internal_error' })
        }
        return Response.json(ack)
      },
    })
    await channel.start()
    assert.ok(socket)
    const send = (payload: ReturnType<typeof message>) =>
      socket!.send(JSON.stringify({ type: 'events_api', envelope_id: payload.event_id, payload }))
    const deliver = async (payload: ReturnType<typeof message>) => {
      const delivered = Promise.withResolvers<void>()
      const unsubscribe = app.store.subscribe(({ type }) => {
        if (type.startsWith('delivery.') && type !== 'delivery.sending') delivered.resolve()
      })
      try {
        send(payload)
        await delivered.promise
      } finally {
        unsubscribe()
      }
    }
    send(message({ user: 'UOTHER', text: 'ask PRIVATE' }))
    await deliver(envelope(1))
    const confirmed = (await app.read('work', workResult)).items.find(
      (row) => row.id === turn(4).threadId,
    )
    assert.equal(confirmed?.status, 'completed')
    assert.equal(confirmed.delivery?.sent, 1)
    send(envelope(1))
    await deliver(envelope(2, 1))
    await deliver(envelope(3))
  } finally {
    const closed = socket && once(socket, 'close')
    await channel?.stop()
    await closed
    server.close()
  }
  assert.deepEqual(posts, [
    'DDM/1731000000.000001',
    'DDM/1731000000.000001',
    'DDM/1731000000.000003',
  ])
  assert.equal(turn(4).threadId, turn(5).threadId)
  assert.deepEqual([turn(4).status, turn(5).status, turn(6).status], ['sent', 'failed', 'unknown'])
  sim.step('Slack duplicate, missing scope and uncertain result', ambiguous)

  // Hold the network callback independently of the process lifecycle.
  function connect() {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const route = makeRouter(
      identity,
      slackMessages(createChannelHandler(app.agent)),
      async (reply) => {
        observeAttempt()
        posts.push(reply.channel + '/' + reply.thread_ts)
        started.resolve()
        await release.promise
      },
      (problem) => reports.push(problem),
    )
    return { route, started, release }
  }
  const slack = connect()
  const pending = slack.route(envelope(4))
  try {
    await Promise.race([slack.started.promise, pending])
    assert.equal(await slack.route(envelope(4)), 'duplicate')
    const current = turn(7)
    assert.equal(current.status, 'sending')
    assert.equal(recordDirectReply(app.store, { ...current, source: 'telegram' }, 'sent'), false)
    assert.equal(
      recordDirectReply(app.store, { ...current, threadId: turn(6).threadId }, 'sent'),
      false,
    )
    assert.equal(recordDirectReply(app.store, current, 'sending'), false)
    const work = await app.read('work', workResult)
    assert.equal(work.items.find((item) => item.id === current.threadId)?.delivery?.sending, 1)
    await sim.advance(sim.choose([25, 180, 1230]))
    await app.restart()
  } finally {
    slack.release.resolve()
    await pending
  }
  assert.equal(turn(7).status, 'unknown')
  assert.equal(recordDirectReply(app.store, turn(7), 'sent'), false)
  const restarted = connect()
  assert.equal(await restarted.route(envelope(4)), 'ignored')
  await deliverTelegram()
  assert.equal(attempts.length, 8)
  assert.equal(posts.length, 4)
  assert.equal(destinations.length, 4)
  sim.step('Restart leaves in-flight delivery unknown, without replaying either transport')

  const work = await app.read('work', workResult)
  const tools = await app.read('tools', toolsResult)
  const intake = await app.read('intake', intakeResult)
  assert.equal(intake.view, 'feed')
  assert.equal(intake.entries.length, 8)
  for (const source of ['slack', 'telegram'] as const) {
    const channel = tools.tools.find((tool) => tool.id === source)?.activity
    assert.deepEqual([channel?.completed, channel?.failed, channel?.uncertain], [1, 1, 2])
    const history = await app.read('activity', activityResult, { source, stage: 'delivery' })
    assert.equal(history.entries.length, 8)
    const receipts = app.store.list('directReply').filter((item) => item.source === source)
    assert.equal(receipts.length, 4)
    for (const receipt of receipts) {
      assert.deepEqual(Object.keys(receipt).sort(), [
        'id',
        'source',
        'status',
        'threadId',
        'updatedAt',
      ])
      assert.match(receipt.id, /^[a-f0-9]{64}$/)
      assert.match(receipt.threadId, /^[a-f0-9]{64}$/)
      const item: Arrival | undefined = intake.entries.find(
        (row) => row.ref.kind === 'thread' && row.ref.entry === receipt.id,
      )
      assert.equal(item?.status, receipt.status)
      const events = history.entries.filter(
        (row) => row.intake?.kind === 'thread' && row.intake.entry === receipt.id,
      )
      assert.deepEqual(
        events.map((row) => row.type),
        ['delivery.' + receipt.status, 'delivery.sending'],
      )
      for (const event of events) assert.deepEqual(event.intake, item?.ref)
    }
    for (const item of work.items.filter((row) => row.source === source)) {
      assert.equal(item.delivery?.destination, source + '-dm')
      assert.equal(item.status, item.delivery.failed ? 'failed' : 'blocked')
    }
  }
  assert.equal(work.items.length, 6)
  assert.doesNotMatch(
    JSON.stringify([reports, attempts, tools]),
    /PRIVATE|UOWNER|EvDelivery|DDM|123:fake|Saved response|worker backlog/,
  )
  sim.step('Intake, Work, Tools and Activity agree on transport outcomes for each turn')

  const delayed = restarted.route(envelope(5))
  try {
    await Promise.race([restarted.started.promise, delayed])
    await app.send('/api/commands', {
      requestId: 'remove',
      command: { type: 'thread.delete', id: turn(8).threadId },
    })
  } finally {
    restarted.release.resolve()
    await delayed
  }
  assert.equal(turn(8), undefined)
  assert.equal(recordDirectReply(app.store, attempts[8]!, 'sending'), false)
  assert.equal(app.store.list('directReply').length, 8)
  sim.step('A late acknowledgment cannot recreate deleted receipts')
})
