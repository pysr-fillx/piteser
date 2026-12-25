import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import { Agent, Store } from '@piteser/agent'
import { identity, message } from '../demo/fixture.ts'
import { makeRouter } from '../packages/slack/src/router.ts'
import {
  createChannelHandler,
  createTelegramChannel,
  slackMessages,
  type ChannelHandler,
  type DirectMessage,
} from '../apps/bot/src/channels/index.ts'

function fixture(t: TestContext) {
  const agent = new Agent(
    new Store(':memory:'),
    {
      providers: () => [
        { id: 'cod', label: 'Codex', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate() {
        yield 'Reply'
      },
    },
    { connections: [], lookup: async () => [] },
  )
  t.after(() => agent.close())
  const received: DirectMessage[] = []
  const handle = createChannelHandler(agent)
  const record: ChannelHandler = (event, signal) => {
    received.push(event)
    return handle(event, signal)
  }
  return { record, received, notes: () => agent.store.list('memory').map((item) => item.text) }
}

test('Slack shares and quoted passages still get replies without teaching Piteser', async (t) => {
  const { record, received, notes } = fixture(t)
  const replies: string[] = []
  const route = makeRouter(identity, slackMessages(record), ({ text }) => {
    replies.push(text)
  })
  const rich = (type: string) => [
    {
      type: 'rich_text',
      elements: [{ type, elements: [{ type: 'text', text: 'quoted detail' }] }],
    },
  ]
  const ambiguous = [
    { attachments: [{ is_share: true, text: 'quoted detail' }] },
    { attachments: [{ is_msg_unfurl: true }] },
    { attachments: [{ is_reply_unfurl: true }] },
    { attachments: [{ is_thread_root_unfurl: true }] },
    { blocks: rich('rich_text_quote') },
    { blocks: rich('rich_text_preformatted') },
  ]
  for (const [i, metadata] of ambiguous.entries()) {
    await route(message({ text: 'Harbor is our app.', ...metadata }, { event_id: 'shared' + i }))
  }
  assert.deepEqual(
    replies,
    ambiguous.map(() => 'Reply'),
  )
  assert.deepEqual(notes(), [])
  assert.ok(received.every((item) => item.allowLearning === false))
  assert.doesNotMatch(JSON.stringify(received), /quoted detail|attachments|blocks/)

  await route(message({ text: 'Harbor is our app.', blocks: rich('rich_text_section') }))
  await route(
    message(
      { text: 'remember Project notes', attachments: [{ is_app_unfurl: true }] },
      { event_id: 'manual' },
    ),
  )
  assert.ok(received.slice(-2).every((item) => !('allowLearning' in item)))
  assert.deepEqual(notes(), ['Project notes', 'Harbor is our app.'])
})

test(
  'Telegram keeps quotes, external replies and spoilers out of memory',
  { timeout: 4000 },
  async (t) => {
    const { record, received, notes } = fixture(t)
    const command = { type: 'bot_command', offset: 0, length: 4 }
    const ambiguous = [
      { quote: { text: 'quoted detail', position: 0 } },
      { external_reply: { origin: { type: 'hidden_user', sender_user_name: 'quoted detail' } } },
      ...['blockquote', 'expandable_blockquote', 'spoiler'].map((type) => ({
        entities: [command, { type, offset: 5, length: 18 }],
      })),
    ]
    const batch = [
      ...ambiguous,
      { forward_origin: { type: 'hidden_user' } },
      {
        entities: [command, { type: 'bold', offset: 5, length: 6 }],
        text: '/ask Cove is our app.',
      },
    ].map((metadata, i) => ({
      update_id: i + 1,
      message: {
        message_id: i + 1,
        chat: { type: 'private', id: 601 },
        from: { id: 601, is_bot: false },
        text: '/ask Harbor is our app.',
        ...metadata,
      },
    }))
    const done = Promise.withResolvers<void>()
    const success = (result: unknown) => Response.json({ ok: true, result })
    let delivered = false
    let replies = 0
    const telegram = createTelegramChannel(
      { botToken: '12345:fixture-token', ownerId: 601 },
      record,
      {
        fetchImpl: async (url, options) => {
          assert.ok(typeof url === 'string' && options?.signal)
          if (url.endsWith('/getMe')) return success({ id: 12345, is_bot: true })
          if (url.endsWith('/sendMessage')) return success({ message_id: ++replies })
          if (!delivered) {
            delivered = true
            return success(batch)
          }
          done.resolve()
          await once(options.signal, 'abort')
          return success([])
        },
      },
    )
    t.after(() => telegram.stop())
    await telegram.start()
    await done.promise
    assert.equal(replies, ambiguous.length + 1)
    assert.equal(received.length, ambiguous.length + 1)
    assert.ok(received.slice(0, -1).every((item) => item.allowLearning === false))
    assert.equal('allowLearning' in received.at(-1)!, false)
    assert.doesNotMatch(JSON.stringify(received), /quoted detail|entities|external_reply/)
    assert.deepEqual(notes(), ['Cove is our app.'])
  },
)
