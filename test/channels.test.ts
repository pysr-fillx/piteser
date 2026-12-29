import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Agent, Store } from '@piteser/agent'
import { SetupError, type ChatContext, type Provider } from '@piteser/core'
import { identity, mention, message } from '../demo/fixture.ts'
import { makeRouter, type Reply } from '../packages/slack/src/router.ts'
import {
  createChannelHandler,
  createTelegramChannel,
  readTelegramSettings,
  slackMessages,
  type ChannelHandler,
  type DirectMessage,
} from '../apps/bot/src/channels/index.ts'

function fixture(directory = ':memory:', answer?: (context: ChatContext) => string) {
  const calls: ChatContext[] = []
  const lookups: string[] = []
  const providers: Provider[] = ['cod', 'codeo', 'claude']
  const agent = new Agent(
    new Store(directory),
    {
      providers: () =>
        providers.map((id) => ({
          id,
          label: id,
          available: true,
          models: [id + '-test'],
          defaultModel: id + '-test',
        })),
      async *generate(context) {
        calls.push(context)
        yield answer?.(context) ?? context.selection.provider + ' reply'
      },
    },
    {
      connections: [],
      async lookup(service, query) {
        lookups.push(service + ' ' + query)
        return [{ title: 'Found a result' }]
      },
    },
  )
  const handle = createChannelHandler(agent)
  let delivery = 0
  // A third transport can pass approved messages without a provider SDK.
  const send = (text: string, override: Partial<DirectMessage> = {}) =>
    handle({
      source: 'slack',
      account: ['test'],
      conversation: ['inbox'],
      deliveryId: String(++delivery),
      text,
      ...override,
    })
  return { agent, handle, send, calls, lookups }
}

test('a fake transport shares task, memory, search and approval events with the agent', async (t) => {
  const { agent, send, lookups } = fixture()
  t.after(() => agent.close())
  const events: string[] = []
  agent.store.subscribe((event) => events.push(event.type))
  assert.match((await send('/start')) ?? '', /approve/)
  assert.match((await send('task')) ?? '', /invalid input/)
  assert.equal(await send('ordinary chat', { source: 'telegram' }), null)
  assert.equal(await send('/unknown command'), null)
  await send('/task Call Mira')
  const task = agent.store.list('task')[0]!
  assert.equal(await send('tasks'), '○ ' + task.id.slice(0, 8) + ' Call Mira · Piteser · open')
  await send('done ' + task.id.slice(0, 8))
  assert.equal(agent.store.read('task', task.id)?.done, true)
  await send('remember I use metric')
  const memory = agent.store.list('memory')[0]!
  assert.match((await send('memories')) ?? '', /I use metric/)
  await send('forget ' + memory.id)
  assert.equal(await send('memories'), 'No saved memories.')
  for (const service of ['github', 'notion', 'gmail']) {
    await send(service + ' release notes')
    const approval = agent.store.list('approval')[0]!
    const prefix = approval.id.slice(0, 8)
    assert.ok((await send('approvals'))?.includes(prefix))
    assert.deepEqual(lookups, [])
    if (service !== 'gmail') {
      assert.equal(await send('deny ' + prefix), 'Request denied.')
    } else {
      const command = 'approve ' + prefix
      assert.equal(await send(command, { source: 'telegram' }), 'Found a result')
      assert.match((await send(command)) ?? '', /no longer pending/)
    }
  }
  assert.deepEqual(lookups, ['gmail release notes'])
  assert.equal(await send('approvals'), 'No pending approvals.')
  assert.deepEqual(events, [
    'task.created',
    'task.updated',
    'memory.saved',
    'memory.forgotten',
    'approval.requested',
    'approval.denied',
    'approval.requested',
    'approval.denied',
    'approval.requested',
    'approval.accepted',
    'action.completed',
  ])
})

test('a short or ambiguous approval ID cannot authorize the wrong action', async (t) => {
  const { agent, send } = fixture()
  t.after(() => agent.close())
  for (const id of ['1234abcd-1', '1234abcd-2']) {
    agent.store.commit(null, {
      type: 'approval.requested',
      approval: {
        id,
        source: 'web',
        createdAt: 1,
        status: 'pending',
        action: { kind: 'task', title: id },
      },
    })
  }
  assert.match((await send('approve 1234')) ?? '', /8 characters/)
  assert.match((await send('approve 1234abcd')) ?? '', /Several IDs/)
  assert.match((await send('approvals')) ?? '', /1234abcd-2/)
  assert.equal(agent.store.list('task').length, 0)
  await send('approve 1234ABCD-2')
  assert.deepEqual(
    agent.store.list('task').map((record) => record.title),
    ['1234abcd-2'],
  )
  assert.match((await send('approve 1234abcd')) ?? '', /Several IDs/)
})

test('ordinary owner Slack DMs reach Piteser and a reviewed delegation returns through the same thread', async (t) => {
  const { agent, handle, calls } = fixture(':memory:', (context) =>
    context.assignment
      ? 'First draft ready.'
      : JSON.stringify({ piteser: { kind: 'delegate', botId: 'planner', title: 'Write a draft' } }),
  )
  t.after(() => agent.close())
  await agent.dispatch(
    'configure',
    {
      type: 'bot.update',
      id: 'piteser',
      name: 'Piteser',
      role: 'Coordinate writing.',
      provider: 'claude',
      model: 'claude-test',
    },
    'web',
  )
  const replies: Reply[] = []
  const route = makeRouter(identity, slackMessages(handle), (reply) => {
    replies.push(reply)
  })
  const dm = (event_id: string, text: string) => message({ text, thread_ts: '42' }, { event_id })
  assert.equal(await route(dm('invalid', '/delete-everything')), 'ignored')
  assert.equal(await route(dm('unknown', '!unknown')), 'ignored')
  assert.equal(calls.length, 0)
  const initial = dm('plain', 'Please have Planner write a draft.')
  assert.equal(await route(initial), 'sent')
  assert.equal(await route(initial), 'duplicate')
  const approval = agent.store.list('approval')[0]!
  assert.equal(approval.source, 'slack')
  assert.equal(calls[0]?.bot?.name, 'Piteser')
  assert.equal(calls[0]?.selection.provider, 'claude')
  assert.equal(calls[0]?.prompt, initial.event.text)
  assert.equal(agent.store.list('task').length, 0)
  assert.match(replies[0]!.text, /Delegate .*Planner.*approve/s)
  const approve = dm('allow', 'approve ' + approval.id.slice(0, 8))
  assert.equal(await route(approve), 'sent')
  assert.equal(await route(approve), 'duplicate')
  assert.equal(calls[1]?.bot?.name, 'Planner')
  assert.equal(calls[1]?.selection.provider, 'cod')
  assert.equal(calls[1]?.prompt, 'Write a draft')
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1]?.history, [])
  assert.deepEqual(
    replies.map((r) => [r.channel, r.thread_ts, r.mrkdwn]),
    [
      ['DDM', '42', false],
      ['DDM', '42', false],
    ],
  )
  assert.match(replies[1]!.text, /Piteser · Planner · [a-z0-9]+\nFirst draft ready\./)
  assert.equal(agent.store.read('approval', approval.id)?.status, 'completed')
})

test('Piteser lists bots, assigns, reassigns, runs and reports tasks without repeating delivered work after restart', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-handoff-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const { agent, send, calls } = fixture(directory)
  const work = { deliveryId: 'handoff' }
  try {
    assert.match((await send('bots'))!, /Piteser · Coordinator.*\nPlanner · Specialist/)
    assert.match((await send('delegate Unknown Go'))!, /No bot/)
    assert.match((await send('delegate Piteser Go'))!, /specialist/)
    assert.match((await send('delegate Planner'))!, /Use/)
    assert.deepEqual(calls, [])
    await send('task Check accessible seating')
    const prefix = agent.store.list('task')[0]!.id.slice(0, 8)
    await send('assign ' + prefix + ' reviewer')
    assert.match((await send('tasks'))!, /Reviewer/)
    await send('assign ' + prefix + ' @PLANNER')
    assert.equal(calls.length, 0)
    const report = await send('work ' + prefix)
    assert.match(report!, /Piteser · Planner/)
    assert.equal(await send('report ' + prefix), report)
    assert.equal(calls.length, 1)
    await send('delegate Reviewer Check the plan', work)
    assert.equal(await send('delegate Reviewer Check the plan', work), null)
    assert.equal(calls.length, 2)
  } finally {
    await agent.close()
  }
  const restarted = fixture(directory)
  try {
    assert.equal(await restarted.send('delegate Reviewer Check the plan', work), null)
    assert.deepEqual(restarted.calls, [])
    assert.equal(restarted.agent.store.list('task').length, 2)
  } finally {
    await restarted.agent.close()
  }
})

test('Slack keeps owner DMs in their thread and never sends public mentions to the agent', async (t) => {
  const { agent, handle, calls } = fixture()
  t.after(() => agent.close())
  const replies: Reply[] = []
  const route = makeRouter(identity, slackMessages(handle), (reply) => {
    replies.push(reply)
  })
  assert.equal(await route(message({ user: 'USTRANGER', text: 'ask private' })), 'ignored')
  for (const text of [
    'ask private',
    'Please help with a task',
    'delegate Reviewer Check private work',
    'bots',
    'report 12345678',
    'task public',
    'memories',
    'approve 12345678',
    'github query',
  ]) {
    const event = { ...mention.event, text: '<@UBOT> ' + text }
    assert.equal(await route({ ...mention, event_id: 'public-' + text, event }), 'ignored')
  }
  assert.equal(await route(mention), 'sent')
  assert.equal(replies[0]?.text, 'Pong! Slack is connected.')
  assert.equal(agent.store.revision, 0)
  assert.equal(calls.length, 0)
  const dm = message({ text: 'ask private', thread_ts: '42' })
  assert.equal(await route(dm), 'sent')
  assert.equal(await route(dm), 'duplicate')
  assert.equal(replies[1]?.channel, 'DDM')
  assert.equal(replies[1]?.thread_ts, '42')
  assert.equal(replies[1]?.text, 'cod reply')
  assert.equal(calls.length, 1)
  await route(message({ text: 'claude follow up', thread_ts: '42' }, { event_id: 'Ev3' }))
  assert.deepEqual(calls[1]?.history, [{ prompt: 'private', reply: 'cod reply' }])
  await route(message({ text: 'codeo new topic', thread_ts: '43' }, { event_id: 'Ev4' }))
  assert.deepEqual(calls[2]?.history, [])
  assert.deepEqual(
    calls.map((c) => c.selection.model),
    ['cod-test', 'claude-test', 'codeo-test'],
  )
})

test('conversation identity is scoped to the account and source and rejects missing IDs', async (t) => {
  const { agent, send, calls } = fixture()
  t.after(() => agent.close())
  await send('ask first', { account: ['bot', 'owner'], conversation: ['a', 'b'] })
  await send('ask second', { account: ['bot', 'owner', 'a'], conversation: ['b'] })
  await send('ask third', {
    source: 'telegram',
    account: ['bot', 'owner'],
    conversation: ['a', 'b'],
    deliveryId: '1',
  })
  await send('ask fourth', { account: ['bot', 'other'], conversation: ['a', 'b'] })
  assert.equal(await send('ask ignored', { conversation: [' '] }), null)
  assert.equal(await send('ask ignored', { deliveryId: '' }), null)
  assert.equal(new Set(calls.map((c) => c.threadId)).size, 4)
  assert.ok(calls.every((c) => c.history.length === 0))
})

const tg = { botToken: '12345:fixture-token', ownerId: 601 }
const privateMessage = {
  message_id: 7,
  chat: { type: 'private', id: tg.ownerId },
  from: { id: tg.ownerId, is_bot: false },
  text: '/ask test',
}
const me = { id: 12345, is_bot: true }
const success = (result: unknown) => Response.json({ ok: true, result })

test('Telegram is opt-in, rejects partial settings and never echoes a token on failure', async () => {
  const env = { TELEGRAM_BOT_TOKEN: tg.botToken, TELEGRAM_OWNER_ID: '601' }
  assert.deepEqual(readTelegramSettings(env), tg)
  assert.equal(readTelegramSettings({}), undefined)
  assert.equal(readTelegramSettings({ TELEGRAM_BOT_TOKEN: ' ', TELEGRAM_OWNER_ID: '' }), undefined)
  for (const override of [
    { TELEGRAM_BOT_TOKEN: '' },
    { TELEGRAM_OWNER_ID: '' },
    { TELEGRAM_OWNER_ID: '-601' },
    { TELEGRAM_OWNER_ID: '9007199254740993' },
    { TELEGRAM_BOT_TOKEN: tg.botToken + '/invalid' },
  ])
    assert.throws(
      () => readTelegramSettings({ ...env, ...override }),
      (e: unknown) => e instanceof SetupError && !e.message.includes(tg.botToken),
    )
  const channel = createTelegramChannel(tg, async () => null, {
    fetchImpl: async (url) => {
      throw new Error(typeof url === 'string' ? url : tg.botToken)
    },
  })
  await assert.rejects(
    channel.start(),
    (e: unknown) => e instanceof SetupError && !e.message.includes(tg.botToken),
  )
  await channel.stop()
})

// Return one batch, then hold the next long poll until the channel stops.
async function telegramBatch(handle: ChannelHandler, batch: unknown[], failSend = false) {
  const requests: { url: string; body: unknown; redirect: unknown }[] = []
  const errors: string[] = []
  const waiting = Promise.withResolvers<void>()
  let pending: AbortSignal | null | undefined
  let delivered = false
  const channel = createTelegramChannel(tg, handle, {
    report: (message) => errors.push(message),
    fetchImpl: async (url, options) => {
      assert.ok(typeof url === 'string' && typeof options?.body === 'string')
      requests.push({
        url,
        body: JSON.parse(options.body),
        redirect: options.redirect,
      })
      if (url.endsWith('/getMe')) return success(me)
      if (url.endsWith('/sendMessage')) {
        if (failSend) throw new Error(url)
        return success({ message_id: 11 })
      }
      if (!delivered) {
        delivered = true
        return success(batch)
      }
      pending = options?.signal
      waiting.resolve()
      return new Promise<Response>((_, reject) =>
        pending?.addEventListener('abort', () => reject(new Error('stopped')), { once: true }),
      )
    },
  })
  await Promise.all([channel.start(), channel.start()])
  await waiting.promise
  await channel.stop()
  assert.ok(pending?.aborted)
  assert.ok(
    requests.every(
      (request) =>
        request.redirect === 'error' &&
        request.url.startsWith('https://api.telegram.org/bot' + tg.botToken + '/'),
    ),
  )
  return { requests, errors }
}

test(
  'stopping Telegram cancels an active owner request without sending a late reply',
  { timeout: 4000 },
  async () => {
    const active = Promise.withResolvers<void>()
    let requests = 0
    const channel = createTelegramChannel(
      tg,
      async (_message, signal) => {
        assert.ok(signal)
        active.resolve()
        await once(signal, 'abort')
        return 'too late'
      },
      {
        fetchImpl: async () =>
          ++requests === 1 ? success(me) : success([{ update_id: 1, message: privateMessage }]),
      },
    )
    await channel.start()
    await active.promise
    await channel.stop()
    assert.equal(requests, 2)
  },
)

test(
  'Telegram polls only original owner texts and replies in the same private topic',
  { timeout: 4000 },
  async () => {
    const ignored = [
      { chat: { id: 601, type: 'group' } },
      { chat: { id: 602, type: 'private' } },
      { from: { id: 602, is_bot: false } },
      { from: { id: 601, is_bot: true } },
      { forward_origin: {} },
      { via_bot: {} },
      { text: '  ' },
      { from: null },
    ].map((overrides, update_id) => ({ update_id, message: { ...privateMessage, ...overrides } }))
    const messages: DirectMessage[] = []
    const { requests, errors } = await telegramBatch(
      async (value) => {
        messages.push(value)
        return 'private reply'
      },
      [
        ...ignored,
        { update_id: 30, edited_message: privateMessage },
        { update_id: 31, message: { ...privateMessage, message_thread_id: 17 } },
        { update_id: 31, message: privateMessage },
        { update_id: 32, message: { ...privateMessage, chat: { type: 'group', id: 601 } } },
      ],
    )
    assert.deepEqual(messages, [
      {
        source: 'telegram',
        account: ['12345', '601'],
        conversation: ['601', '17'],
        deliveryId: '31',
        text: '/ask test',
      },
    ])
    assert.deepEqual(
      requests.map((request) => request.url.split('/').at(-1)),
      ['getMe', 'getUpdates', 'sendMessage', 'getUpdates'],
    )
    assert.deepEqual(requests[2]?.body, {
      chat_id: 601,
      message_thread_id: 17,
      reply_parameters: { message_id: 7 },
      link_preview_options: { is_disabled: true },
      text: 'private reply',
    })
    assert.deepEqual(requests[3]?.body, { offset: 33, timeout: 25, allowed_updates: ['message'] })
    assert.deepEqual(errors, [])
  },
)

test(
  'after a restart redelivered Telegram updates cannot repeat a run or mutation',
  { timeout: 4000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'piteser-channel-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const batch = [
      { update_id: 20, message: privateMessage },
      { update_id: 21, message: { ...privateMessage, message_id: 8, text: '/task check inbox' } },
    ]
    const initial = fixture(directory)
    const { requests, errors } = await telegramBatch(initial.handle, batch, true)
    assert.equal(initial.calls.length, 1)
    assert.equal(requests.filter((request) => request.url.endsWith('/sendMessage')).length, 2)
    assert.equal(errors.length, 2)
    assert.ok(errors.every((error) => !error.includes(tg.botToken)))
    await initial.agent.close()
    const restarted = fixture(directory)
    t.after(() => restarted.agent.close())
    const result = await telegramBatch(restarted.handle, [
      ...batch,
      { update_id: 22, message: { ...privateMessage, message_id: 9, text: 'ask next' } },
    ])
    assert.equal(
      result.requests.filter((request) => request.url.endsWith('/sendMessage')).length,
      1,
    )
    assert.equal(restarted.calls.length, 1)
    assert.deepEqual(restarted.calls[0]?.history, [{ prompt: 'test', reply: 'cod reply' }])
    assert.equal(restarted.agent.store.list('task').length, 1)
  },
)

test('long approval lists never expose an ID beside an incomplete action', async (t) => {
  const { agent, send } = fixture()
  t.after(() => agent.close())
  const value = 'x'.repeat(2000)
  for (const id of ['12345678', '87654321']) {
    agent.store.commit(null, {
      type: 'approval.requested',
      approval: {
        id,
        source: 'web',
        createdAt: 1,
        status: 'pending',
        action: { kind: 'memory', text: value },
      },
    })
  }
  const output = await send('approvals')
  assert.ok(output)
  assert.ok(output.includes('87654321 Remember “' + value + '”'))
  assert.ok(!output.includes('12345678'))
  assert.match(output, /Open Piteser/)
})

test(
  'Telegram pauses after rate limiting and stop interrupts the wait',
  { timeout: 4000 },
  async () => {
    const limited = Promise.withResolvers<void>()
    let requests = 0
    const channel = createTelegramChannel(tg, async () => 'reply', {
      report: () => limited.resolve(),
      fetchImpl: async (_url, options) => {
        requests++
        if (requests === 1) return success(me)
        if (requests === 2) return success([{ update_id: 1, message: privateMessage }])
        if (requests === 3)
          return Response.json({ ok: false, parameters: { retry_after: 10 } }, { status: 429 })
        return new Promise<Response>((_, reject) =>
          options?.signal?.addEventListener('abort', () => reject(new Error('stopped')), {
            once: true,
          }),
        )
      },
    })
    await channel.start()
    await limited.promise
    await new Promise<void>((resolve) => setImmediate(resolve))
    await channel.stop()
    assert.equal(requests, 3)
  },
)

test('owner DMs can pause learning across transports and inspect or forget a learned fact', async (t) => {
  const { agent, send, calls } = fixture()
  t.after(() => agent.close())
  const telegram = { source: 'telegram' } as const
  assert.match((await send('Harbor is our product.'))!, /Saved to memory/)
  assert.equal(agent.store.list('memory')[0]?.learned?.source, 'slack')
  const id = agent.store.list('memory')[0]!.id
  assert.match((await send('memory off', telegram))!, /paused/)
  assert.equal(await send('ask Harbor is our website.', telegram), 'cod reply')
  assert.deepEqual(calls.at(-1)?.memories, ['Harbor is our product.'])
  assert.equal(await send('Beacon is our app.'), 'cod reply')
  assert.equal(await send('memories', telegram), id.slice(0, 8) + ' Harbor is our product.')
  assert.match((await send('memory on'))!, /is on/)
  assert.match((await send('/ask Beacon is our app.', telegram))!, /Saved to memory/)
  assert.equal(agent.store.list('memory')[0]?.learned?.source, 'telegram')
  assert.equal(await send('memories HARBOR'), id.slice(0, 8) + ' Harbor is our product.')
  assert.equal(await send('memories absent', telegram), 'No matching memories.')
  assert.equal(await send('forget ' + id.slice(0, 8)), 'Memory removed.')
  assert.equal(await send('Lyra is our app.', { allowLearning: false }), 'cod reply')
  assert.match((await send('memory off', { allowLearning: false }))!, /separate/)
  assert.equal(agent.snapshot().automaticMemory, true)
  assert.equal(agent.store.list('memory').length, 1)
  assert.ok(calls.every((c) => c.history.every((h) => !h.reply.includes('Saved to memory'))))
})

test('channel task lists identify blockers but only the paired client edits links', async (t) => {
  const { agent, send, calls } = fixture()
  t.after(() => agent.close())
  await send('task Check dates')
  const parent = agent.store.list('task')[0]!
  await agent.dispatch(
    'new',
    { type: 'task.create', title: 'Review dates', botId: 'planner', dependsOn: [parent.id] },
    'web',
    'phone',
  )
  const child = agent.store.list('task').find((task) => task.title === 'Review dates')!
  assert.match((await send('tasks'))!, /Review dates · Planner · blocked/)
  assert.match((await send('work ' + child.id))!, /Complete all dependencies/)
  await send('done ' + parent.id)
  assert.equal(calls.length, 0)
  assert.match((await send('tasks'))!, /Review dates · Planner · open/)
  assert.match((await send('work ' + child.id))!, /cod reply/)
  assert.equal(calls.length, 1)
})
