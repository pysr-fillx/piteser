import assert from 'node:assert/strict'
import type { SlackMentionTransport } from '@piteser/core'
import { createSlackConnector } from '@piteser/slack'
import { settings, auth, identity } from '../../demo/fixture.ts'
import { scenario } from '../harness.ts'

// Follow an opted-in request all the way to the adapter's last pre-send
// check. Only the Slack Web API and the model/evidence sources are scripted.
export default scenario('confirmation', async (sim) => {
  const room = {
    id: 'CTEAM',
    name: 'team',
    is_shared: false,
    is_ext_shared: false,
    is_archived: false,
  }
  const stamp = (n: number) => ((sim.now() + n) / 1000).toFixed(6)
  const thread = stamp(-86400000)
  const parent = { type: 'message', user: 'UMAYA', ts: thread, text: 'Root' }
  let entry: object
  let membership: object = room
  let transport: SlackMentionTransport | undefined
  const requests: string[] = []
  const posts: unknown[] = []
  const connector = await createSlackConnector(settings, () => null, {
    onMentionTransport: (value) => {
      transport = value
    },
    async fetchImpl(input, init) {
      const request = new Request(input, init)
      const url = new URL(request.url)
      assert.equal(url.origin, 'https://slack.com')
      if (url.pathname === '/api/auth.test') return Response.json(auth)
      assert.equal(request.redirect, 'error')
      assert.equal(request.headers.get('authorization'), 'Bearer ' + settings.botToken)
      requests.push(url.pathname)
      if (url.pathname === '/api/users.conversations')
        return Response.json({ ok: true, channels: [membership] })
      if (url.pathname === '/api/conversations.replies') {
        assert.equal(url.searchParams.get('channel'), room.id)
        assert.equal(url.searchParams.get('ts'), thread)
        return Response.json({ ok: true, messages: [parent, entry] })
      }
      assert.equal(url.pathname, '/api/chat.postMessage')
      posts.push(await request.json())
      return Response.json({
        ok: true,
        channel: room.id,
        ts: stamp(2),
        message: { thread_ts: thread },
      })
    },
  })
  try {
    assert.ok(transport?.confirmDirect)
    const app = await sim.boot({
      slack: transport,
      autoBoard: true,
      decisions: true,
      services: {
        connections: [],
        lookup: () => assert.fail('No live lookup'),
        specialists: {
          scopes: {},
          async read() {
            return 'Private project notes'
          },
          async forReply() {
            return {
              checked: 1,
              unavailable: 0,
              hits: [],
              api: [
                {
                  repo: 'team/app',
                  sha: 'a1'.repeat(20),
                  registered: 1,
                  files: 1,
                  gaps: { withheldFiles: 0, unresolved: 0 },
                  requested: {},
                  topics: {},
                  routes: [
                    {
                      route: 'GET /example/list',
                      at: 'src/routes.ts:7',
                      guards: [],
                      returns: '{ items }',
                    },
                  ],
                },
              ],
            }
          },
        },
      },
      models: {
        providers: () => [
          { id: 'cod', label: 'Local', available: true, models: ['test'], defaultModel: 'test' },
        ],
        async *generate(input) {
          if (input.slackDecision) yield '{"intent":"investigate"}'
          else if (input.slackAnswerCheck) yield 'SEND'
          else if (input.boardRole === 'coordinator')
            yield JSON.stringify({ summary: 'Private conclusion', reply: 'It returns items [S1].' })
          else yield 'Private report'
        },
      },
    })
    for (const type of ['slack.workspace', 'slack.agentReplies']) {
      await app.send('/api/commands', {
        requestId: type,
        command: { type, enabled: true, expected: app.agent.snapshot().slackWorkspaceVersion },
      })
    }
    const cases: [string, object, object?][] = [
      ['original', {}],
      ['new text', { text: '<@UBOT> Another request' }],
      ['new recipient', {}],
      ['edited', { edited: { ts: stamp(3000) } }],
      ['file added', { files: [{}] }],
      ['different bot', { bot_id: 'BOTHER', bot_profile: undefined }],
      ['different workspace', { team: 'TOTHER' }],
      ['different thread', { thread_ts: stamp(-9999) }],
      ['different message', { ts: stamp(-9999) }],
      ['shared channel', {}, { is_shared: true }],
      ['lost membership', {}, { is_member: false }],
      ['archived channel', {}, { is_archived: true }],
    ]
    for (const [index, [reason, change, channel]] of cases.entries()) {
      await sim.advance(100)
      const text = 'CashMine question ' + index + '. What does GET /example/list return?'
      const ts = stamp(0)
      entry = {
        type: 'message',
        bot_id: 'BTEAM',
        user: 'UAGENT',
        app_id: 'AAGENT',
        team: auth.team_id,
        bot_profile: { id: 'BTEAM', name: 'Team Agent', team_id: auth.team_id },
        thread_ts: thread,
        ts,
        text: '<@UBOT> ' + text,
        ...change,
        ...(reason === 'new recipient' ? { text: '<@UOWNER> ' + text } : {}),
      }
      membership = { ...room, ...channel }
      const offset = requests.length
      const mention = {
        teamId: identity.teamId,
        appId: identity.appId,
        channelId: room.id,
        threadTs: thread,
        messageTs: ts,
        sender: 'bot' as const,
        senderId: 'BTEAM',
        eventId: 'Ev' + index,
        reviewOnly: true as const,
        researchOnly: true as const,
        text,
      }
      const completed = Promise.withResolvers<void>()
      const unsubscribe = app.store.subscribe(({ type }) => {
        if (
          type === 'slack.review_requested' ||
          type === 'slack.reply_sent' ||
          type === 'slack.reply_failed'
        )
          completed.resolve()
      })
      try {
        await app.agent.slackInbox.receive(mention)
        await completed.promise
      } finally {
        unsubscribe()
      }
      const record = app.store.list('slackRequest').find((item) => item.messageTs === ts)
      assert.ok(record)
      assert.equal(record.deciding, false, reason)
      assert.equal(record.status, index === 0 ? 'sent' : 'pending', record.reason)
      if (index > 0) assert.match(record.suggestion ?? '', /returns items/)
      assert.deepEqual(
        requests.slice(offset),
        [
          '/api/users.conversations',
          ...(!channel ? ['/api/conversations.replies'] : []),
          ...(index === 0 ? ['/api/chat.postMessage'] : []),
        ],
        reason,
      )
      assert.equal(posts.length, 1)
      await app.agent.slackInbox.receive({ ...mention, eventId: 'EvRetry' + index })
      await sim.advance(0)
      assert.equal(posts.length, 1)
      sim.step(reason, { state: record.status, requests: requests.slice(offset) })
    }
    assert.deepEqual(posts, [
      {
        channel: room.id,
        thread_ts: thread,
        text: 'Source: team/app@a1a1a1a1\nIt returns items (src/routes.ts:7).',
        mrkdwn: false,
        parse: 'none',
        link_names: false,
        unfurl_links: false,
        unfurl_media: false,
      },
    ])
    await app.restart()
    const saved = app.store.list('slackRequest')
    assert.equal(saved.filter((r) => r.status === 'sent').length, 1)
    assert.equal(saved.filter((r) => r.status === 'pending').length, cases.length - 1)
    assert.equal(posts.length, 1)
    sim.step('Restart retained all held drafts and a single provider acceptance')
  } finally {
    await connector.stop()
  }
})
