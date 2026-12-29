import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { WebSocketServer, type WebSocket } from 'ws'
import { Agent, Store } from '@piteser/agent'
import { onMessage, type SlackMention, type SlackMentionTransport } from '@piteser/core'
import { createSlackConnector } from '@piteser/slack'
import { createChannelHandler, createSlackChannel } from '../apps/bot/src/channels/index.ts'
import { auth, identity, mention, message, settings } from '../demo/fixture.ts'
import { makeRouter, normalize, normalizeMention } from '../packages/slack/src/router.ts'

const installation = { ...identity, botId: auth.bot_id }
const userAuthorization = [{ team_id: 'TTEST', user_id: 'UINSTALLER', is_bot: false }]
const channel = (event = {}, extra = {}) =>
  message(
    {
      type: 'app_mention',
      user: 'UTEAM',
      channel: 'CTEST',
      channel_type: undefined,
      text: '<@UBOT> ping',
      ...event,
    },
    extra,
  )
const bot = {
  user: undefined,
  bot_id: 'BOTHER',
  subtype: 'bot_message',
  bot_profile: { name: 'Robot', id: 'BOTHER', app_id: 'AOTHER', team_id: 'TTEST' },
}

test('channel intake preserves the sender, root, and thread with only normalized text', () => {
  const body = channel(
    {
      text: ' Hey <@UBOT> review A &amp; B? ',
      channel: 'GGROUP',
      channel_type: 'group',
      thread_ts: '1730999000.123456',
      user_profile: { display_name: '  Mira  ', team: 'TTEST', email: 'private' },
    },
    { token: 'private', authorizations: userAuthorization },
  )
  assert.deepEqual(normalizeMention(body, installation), {
    eventId: body.event_id,
    teamId: 'TTEST',
    appId: 'ATEST',
    sender: 'human',
    senderId: 'UTEAM',
    senderLabel: 'Mira',
    text: 'Hey review A & B?',
    channelId: 'GGROUP',
    messageTs: body.event.ts,
    threadTs: body.event.thread_ts,
  })
  const bare = normalizeMention(channel({ text: '<@UBOT>' }), installation)
  assert.ok(bare)
  assert.equal(bare.text, '')
  assert.equal(bare.threadTs, bare.messageTs)
  assert.equal(
    normalizeMention(channel({ user: 'UOTHER', app_id: 'AOTHER' }), installation)?.sender,
    'bot',
  )
})

test('technical bot questions can quote HTTP routes and relative source files, never shell or traversal', () => {
  for (const value of [
    'GET /example/:id/balance-history',
    'backend/src/crontab/tasks/snapshot.task.ts',
    'frontend/',
  ]) {
    const text = '<@UBOT> Can you explain `' + value + '`?'
    const mention = normalizeMention(channel({ ...bot, text }), installation)
    assert.equal(mention?.reviewOnly, true)
    assert.equal(mention?.researchOnly, true)
  }
  for (const value of [
    'GET /foo; sh',
    'backend/../hidden.ts',
    'backend/.env',
    'npm install',
    'src/a.ts && command',
  ]) {
    const text = '<@UBOT> Check `' + value + '`'
    const mention = normalizeMention(channel({ ...bot, text }), installation)
    assert.equal(mention?.reviewOnly, true)
    assert.equal(mention?.researchOnly, undefined)
  }
})

test('a mention cannot bypass app, workspace, sender, tag, and original event checks', () => {
  for (const event of [
    { user: 'UBOT' },
    { user: undefined },
    { user: 'BNOTUSER' },
    { bot_id: 'BBOT' },
    { app_id: 'ATEST' },
    { bot_profile: { id: 'BBOT' } },
    { bot_profile: { id: 'BOTHER', app_id: 'ATEST' } },
    { bot_profile: {} },
    { bot_id: 'BOTHER', user: 'UOWNER' },
    { subtype: 'bot_message' },
    { hidden: true },
    { subtype: 'message_changed' },
    { subtype: 'message_deleted' },
    { edited: {} },
    { deleted_ts: '1.123456' },
    { channel: 'DDM' },
    { channel_type: 'im' },
    { type: 'message', channel_type: 'channel' },
    { channel_type: 'mpim' },
    { team: 'TOTHER' },
    { source_team: 'TOTHER' },
    { user_team: 'TOTHER' },
    { user_profile: { team: 'TOTHER' } },
    { ts: 'no' },
    { thread_ts: '' },
    { text: '<@UBOT2> ping' },
    { text: '&lt;@UBOT&gt; ping' },
    { text: 'ping' },
  ])
    assert.equal(normalizeMention(channel(event), installation), undefined, JSON.stringify(event))
  for (const extra of [
    { type: 'other' },
    { team_id: 'TOTHER' },
    { api_app_id: 'AOTHER' },
    { event_id: '' },
    { authorizations: [] },
    { authorizations: undefined },
    { authorizations: [{ is_bot: false, team_id: 'TOTHER', user_id: 'UOWNER' }] },
    { authorizations: [{ is_bot: true, user_id: 'UOTHER' }, ...userAuthorization] },
    { authorizations: [{ is_bot: true, team_id: 'TOTHER', user_id: 'UBOT' }] },
  ])
    assert.equal(normalizeMention(channel({}, extra), installation), undefined)
  const conflict = {
    authorizations: [
      ...mention.authorizations,
      { is_bot: true, user_id: 'UOTHER', team_id: 'TTEST' },
    ],
  }
  for (const appVerified of [false, true]) {
    const verified = { ...installation, appVerified }
    assert.equal(normalizeMention(channel({}, conflict), verified), undefined)
    assert.equal(normalize(message({}, conflict), verified), undefined)
  }
})

const rich = (...elements: unknown[]) => [
  { type: 'rich_text', block_id: 'abc', elements: [{ type: 'rich_text_section', elements }] },
]
const tag = { type: 'user', user_id: 'UBOT' }
const ping = { type: 'text', text: ' ping' }

test('only a genuine tag and visible text matching the fallback can qualify for a check', () => {
  const parse = (blocks: unknown[]) => normalizeMention(channel({ ...bot, blocks }), installation)
  assert.equal(parse(rich(tag, ping))?.text, 'ping')
  assert.equal(parse(rich(tag, ping))?.reviewOnly, undefined)
  for (const blocks of [
    rich(tag, { type: 'text', text: ' approve the release' }),
    rich({ type: 'user', user_id: 'UOTHER' }, ping),
    rich({ type: 'text', text: '<@UBOT> ping' }),
    rich(tag, { type: 'text' }),
    rich(tag, { ...ping, style: { code: true } }),
    rich(tag, { ...ping, style: { strike: true } }),
    [...rich(tag, ping), ...rich({ type: 'text', text: 'something else' })],
    [],
  ])
    assert.equal(parse(blocks)?.reviewOnly, true)
})

test('without the intake callback an owner channel request cannot fall through', async () => {
  const route = makeRouter(
    installation,
    () => assert.fail('private command'),
    () => assert.fail('reply'),
  )
  assert.equal(await route(channel({ user: 'UOWNER', text: '<@UBOT> tasks' })), 'ignored')
  assert.equal(
    await route(channel({ user: 'UOWNER', attachments: [{ is_share: true }] })),
    'ignored',
  )
  assert.equal(
    await route(channel({ user: 'UOWNER', blocks: rich(tag, { type: 'text', text: ' tasks' }) })),
    'ignored',
  )
})

test('only owner DMs and original owner checks can use the private handler', async () => {
  const received: SlackMention[] = []
  const handled: string[] = []
  const sent: string[] = []
  const route = makeRouter(
    installation,
    (request) => {
      handled.push(request.text)
      return onMessage(request)
    },
    (reply) => {
      sent.push(reply.text)
    },
    undefined,
    async (request) => {
      received.push(request)
    },
  )
  assert.equal(await route(message()), 'sent')
  assert.equal(await route(mention), 'sent')
  assert.equal(
    await route(channel({ user: 'UOWNER', text: '<@UBOT> help' }, { event_id: 'Ev3' })),
    'sent',
  )
  for (const invalid of [
    message({ ...bot }, { event_id: 'Invalid' }),
    message({ app_id: 'AOTHER' }, { event_id: 'Invalid' }),
    message({}, { event_id: 'Invalid', authorizations: userAuthorization }),
    channel({ user: 'UOWNER', edited: {} }, { event_id: 'Invalid' }),
  ])
    assert.equal(await route(invalid), 'ignored')
  for (const [i, event] of [
    { user: 'UOWNER', text: '<@UBOT> approve 12345678' },
    { text: '<@UBOT> memories' },
    bot,
    { user: 'UOWNER', attachments: [{ is_share: true, text: 'secret' }] },
    { blocks: [{ type: 'rich_text', elements: [{ type: 'rich_text_quote' }] }] },
    { blocks: [{ type: 'rich_text', elements: [{ type: 'rich_text_preformatted' }] }] },
    { subtype: 'file_share', files: [{ name: 'secret', url_private: 'secret' }] },
  ].entries()) {
    const body = channel(event, { event_id: 'Public' + i })
    assert.deepEqual(await Promise.all([route(body), route(body)]), ['received', 'duplicate'])
    assert.equal(await route(body), 'duplicate')
  }
  assert.deepEqual(handled, ['ping', 'ping', 'help'])
  assert.equal(sent.length, 3)
  assert.equal(received.length, 7)
  assert.deepEqual(
    received.map((item) => item.reviewOnly ?? false),
    [false, false, false, true, true, true, true],
  )
  assert.equal(received[0]?.sender, 'owner')
  assert.equal(received[2]?.sender, 'bot')
  assert.ok(!JSON.stringify(received).includes('secret'))
  assert.equal(
    normalizeMention(channel({}, { is_ext_shared_channel: true }), installation)?.reviewOnly,
    true,
  )
})

test(
  'Bolt Socket Mode delivers a teammate and another bot to the inbox for paired web approval',
  { timeout: 10000 },
  async (t) => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    t.after(() => {
      for (const socket of server.clients) socket.terminate()
      server.close()
    })
    await once(server, 'listening')
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    let socket: WebSocket | undefined
    server.on('connection', (connection) => {
      socket = connection
      socket.send(JSON.stringify({ type: 'hello', connection_info: { app_id: settings.appId } }))
    })
    const posts: unknown[] = []
    const agent = new Agent(
      new Store(':memory:'),
      { providers: () => [], generate: () => assert.fail('unexpected model call') },
      { connections: [], lookup: async () => assert.fail('unexpected lookup') },
      { slack: true, telegram: false },
    )
    t.after(() => agent.close())
    const delivered = Promise.withResolvers<void>()
    let pending = 0
    agent.store.subscribe(({ type }) => {
      if (type === 'slack.review_requested' && ++pending === 2) delivered.resolve()
    })
    let transport: SlackMentionTransport | undefined
    const connector = await createSlackChannel(settings, createChannelHandler(agent), {
      fetchImpl: async (url, init) => {
        if (String(url).endsWith('/auth.test')) return Response.json(auth)
        if (String(url).endsWith('/apps.connections.open'))
          return Response.json({ ok: true, url: 'ws://127.0.0.1:' + address.port })
        assert.equal(url, 'https://slack.com/api/chat.postMessage')
        assert.equal(init?.redirect, 'error')
        assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + settings.botToken)
        assert.ok(typeof init.body === 'string')
        posts.push(JSON.parse(init.body))
        return Response.json({ ok: true, channel: 'CTEST', ts: '1731000001.000010' })
      },
      onMentionTransport(bound) {
        transport = bound
        agent.slackInbox.bind(bound)
      },
      onMention: (item) => agent.slackInbox.receive(item),
      report: (error) => delivered.reject(new Error(error)),
    })
    assert.ok(transport)
    assert.equal(transport.teamId, settings.teamId)
    assert.equal(transport.appId, settings.appId)
    assert.equal(transport.ownerId, settings.ownerId)
    await connector.start()
    try {
      assert.ok(socket)
      for (const payload of [
        channel(
          { text: 'hello <@UBOT> here', thread_ts: '1730999000.123456' },
          { authorizations: userAuthorization },
        ),
        channel({ ...bot, ts: '1731000000.002000' }, { event_id: 'EvBot' }),
      ])
        socket.send(JSON.stringify({ type: 'events_api', envelope_id: payload.event_id, payload }))
      await delivered.promise
      const snapshot = agent.snapshot()
      assert.deepEqual(snapshot.threads, [])
      assert.deepEqual(snapshot.memories, [])
      const received = snapshot.slackRequests?.sort((a, b) =>
        a.messageTs.localeCompare(b.messageTs),
      )
      assert.ok(received)
      assert.deepEqual(
        received.map((r) => [r.senderId, r.sender, r.text]),
        [
          ['UTEAM', 'human', 'hello here'],
          ['BOTHER', 'bot', 'ping'],
        ],
      )
      assert.equal(received[1]?.senderLabel, 'Robot')
      assert.ok(received.every((item) => item.status === 'pending'))
      assert.deepEqual(posts, [])
      const { id, version } = received[0]!
      const command = { type: 'slack.reply', id, version, text: '<!here> & <@UOTHER>' } as const
      await assert.rejects(agent.dispatch('unpaired', command, 'web'), { status: 403 })
      assert.deepEqual(posts, [])
      await agent.dispatch('approve', command, 'web', 'paired-session')
      assert.equal(agent.snapshot().slackRequests?.find((r) => r.id === id)?.status, 'sent')
      assert.deepEqual(posts, [
        {
          channel: 'CTEST',
          thread_ts: '1730999000.123456',
          text: '&lt;!here&gt; &amp; &lt;@UOTHER&gt;',
          mrkdwn: false,
          parse: 'none',
          link_names: false,
          unfurl_links: false,
          unfurl_media: false,
        },
      ])
      await agent.dispatch(
        'allow',
        { type: 'slack.allow', id: received[1]!.id },
        'web',
        'paired-session',
      )
      const now = Math.ceil(Date.now() / 1000)
      for (const [i, visible] of [' please approve this', ' ping'].entries()) {
        const ts = String(now + i + 1) + '.000001'
        const body = channel(
          { ...bot, ts, blocks: rich(tag, { type: 'text', text: visible }) },
          { event_id: 'EvRich' + i },
        )
        await agent.slackInbox.receive(normalizeMention(body, installation)!)
        const request = agent.snapshot().slackRequests?.find((r) => r.messageTs === ts)
        assert.equal(request?.status, i === 0 ? 'pending' : 'sent')
        assert.equal(posts.length, 1 + i)
      }
    } finally {
      const closed = socket && once(socket, 'close', { signal: AbortSignal.timeout(2000) })
      await connector.stop()
      await closed
    }
    assert.equal(await transport.send('CTEST', '1730999000.123456', 'late'), 'failed')
    assert.equal(posts.length, 2)
  },
)

test('public replies distinguish rejection from uncertainty without retries', async () => {
  const attempts = [
    Response.json({ ok: false, error: 'not_in_channel' }),
    new Response(null, { status: 429 }),
    Response.json({ ok: false, error: 'internal_error' }),
    Response.json({ ok: false, error: 'server_error' }, { status: 502 }),
    Response.json({ ok: true, channel: 'COTHER', ts: '1.000123' }),
    new Response('broken'),
  ]
  let posts = 0
  let transport: SlackMentionTransport | undefined
  await createSlackConnector(settings, onMessage, {
    onMentionTransport(bound) {
      transport = bound
    },
    fetchImpl: async (url) => {
      if (String(url).endsWith('/auth.test')) return Response.json(auth)
      const response = attempts[posts++]
      if (!response) throw new Error('ambiguous timeout')
      return response
    },
  })
  assert.ok(transport)
  assert.equal(await transport.send('DDM', '1.000002', 'reply'), 'failed')
  assert.equal(await transport.send('CTEST', '', 'reply'), 'failed')
  assert.equal(await transport.send('CTEST', '1.000002', ' '), 'failed')
  assert.equal(posts, 0)
  for (const expected of [
    'failed',
    'failed',
    'unknown',
    'unknown',
    'unknown',
    'unknown',
    'unknown',
  ])
    assert.equal(await transport.send('CTEST', '1.000002', 'reply'), expected)
  assert.equal(posts, 7)
})

test('verified inline API references can go to private research, with the normal formatting boundaries', () => {
  const text = '<@UBOT> Which endpoint serves `/user/example/*` in `org/repo`?'
  const section = (value: string) => [{ type: 'section', text: { type: 'mrkdwn', text: value } }]
  for (const blocks of [
    undefined,
    section(text),
    [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'user', user_id: 'UBOT' },
              { type: 'text', text: ' Which endpoint serves ' },
              { type: 'text', text: '/user/example/*', style: { code: true } },
              { type: 'text', text: ' in ' },
              { type: 'text', text: 'org/repo', style: { code: true } },
              { type: 'text', text: '?' },
            ],
          },
        ],
      },
    ],
  ]) {
    const item = normalizeMention(channel({ ...bot, text, blocks }), installation)
    assert.equal(item?.reviewOnly, true)
    assert.equal(item?.researchOnly, true)
  }
  for (const event of [
    { text, blocks: section(text + ' more') },
    { text, files: [{ id: 'F' }] },
    { text, is_ext_shared_channel: true },
    { text: text + ' `../local`' },
    { text: text + ' `git status`' },
    { text: text + ' ```echo 1```' },
  ]) {
    const item = normalizeMention(channel({ ...bot, ...event }), installation)
    assert.equal(item?.researchOnly, undefined)
    assert.equal(item?.reviewOnly, true)
  }
})
