import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { WebSocketServer, type WebSocket } from 'ws'
import { Agent, Store } from '@piteser/agent'
import { type SlackMentionTransport } from '@piteser/core'
import { createChannelHandler, createSlackChannel } from '../apps/bot/src/channels/index.ts'
import { auth, identity, message, settings } from '../demo/fixture.ts'
import { normalizeMention } from '../packages/slack/src/router.ts'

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

const rich = (...elements: unknown[]) => [
  { type: 'rich_text', block_id: 'abc', elements: [{ type: 'rich_text_section', elements }] },
]
const tag = { type: 'user', user_id: 'UBOT' }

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
