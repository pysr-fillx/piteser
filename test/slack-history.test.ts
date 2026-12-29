import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSlackConnector, slackHistory, SlackHistoryError } from '@piteser/slack'
import type { SlackHistory, SlackMentionTransport, SlackRequest } from '@piteser/core'
import { auth, settings } from '../demo/fixture.ts'

const bot = { botId: auth.bot_id, botUserId: auth.user_id }
const room = {
  id: 'CTEST',
  name: 'team',
  is_archived: false,
  is_shared: false,
  is_ext_shared: false,
}
const signal = new AbortController().signal
const root = '1798100000.000001'
const window = { since: 1798506000000, until: 1798506120000, threads: [], recovered: false }
const stamp = (n: number) => '1798506032.' + String(n).padStart(6, '0')
const human = (n: number, text: string) => ({ user: 'UTEAM', type: 'message', text, ts: stamp(n) })
const agent = {
  type: 'message',
  bot_id: 'BTEAM',
  user: 'UAGENT',
  app_id: 'AAGENT',
  bot_profile: { id: 'BTEAM', name: 'Team Agent', team_id: 'TTEST' },
  team: 'TTEST',
}
const channels = { channels: [room] }
function fixture(...responses: unknown[]) {
  const calls: URL[] = []
  const reader = slackHistory(settings, bot, async (input, init) => {
    const req = new Request(input, init)
    const url = new URL(req.url)
    assert.equal(url.origin, 'https://slack.com')
    assert.equal(req.method, 'GET')
    assert.equal(req.redirect, 'error')
    assert.equal(req.headers.get('authorization'), 'Bearer ' + settings.botToken)
    assert.ok(!url.search.includes(settings.botToken))
    calls.push(url)
    const reply = responses.shift()
    if (reply instanceof Error) throw reply
    return reply instanceof Response ? reply : Response.json({ ok: true, ...(reply as object) })
  })
  return { reader, calls }
}
const rich = (recipient: string) => {
  const user = { type: 'user', user_id: recipient }
  const title = { type: 'text', text: ' A4 request ', style: { bold: true } }
  const path = { type: 'text', text: 'service/api', style: { code: true } }
  return {
    ...agent,
    thread_ts: root,
    text: '<@' + recipient + '>* A4 request *`service/api`\n',
    blocks: [
      {
        type: 'rich_text',
        block_id: 'r',
        elements: [{ type: 'rich_text_section', elements: [user, title, path] }],
      },
    ],
  }
}
const original = { ...rich('UBOT'), ts: '1798100001.000001' }
const follow = { ...rich('UOWNER'), ts: stamp(1) }
const location = { channelId: room.id, threadTs: root, messageTs: follow.ts }
const active = { ...human(0, 'A4 project'), ts: root, latest_reply: follow.ts, reply_count: 117 }

test('the connector exposes the authenticated reader without fetching until consent and closes its lifetime', async () => {
  let history: SlackHistory<AbortSignal> | undefined
  const calls: string[] = []
  const connector = await createSlackConnector(settings, () => null, {
    fetchImpl: async (url) => {
      calls.push(new URL(String(url)).pathname)
      return Response.json(String(url).includes('auth.test') ? auth : { ok: true, ...channels })
    },
    onHistory: (reader) => {
      history = reader
    },
  })
  assert.deepEqual(calls, ['/api/auth.test'])
  assert.ok(history)
  assert.deepEqual(await history.channels(signal), [{ id: room.id, name: room.name }])
  await connector.stop()
  await assert.rejects(history.channels(signal), { name: 'AbortError' })
  assert.equal(calls.length, 2)
})

test('direct delivery requires a fresh membership check and the same unedited bot question', async (t) => {
  let confirm: SlackMentionTransport['confirmDirect']
  const question: SlackRequest = {
    teamId: 'TTEST',
    appId: 'ATEST',
    channelId: room.id,
    sender: 'bot',
    senderId: agent.bot_id,
    messageTs: stamp(1),
    threadTs: root,
    text: 'What does GET /account/list return?',
    id: 'message',
    version: 2,
    createdAt: 0,
    updatedAt: 0,
    reason: '',
    status: 'pending',
    automatic: false,
  }
  const original = {
    ...agent,
    ts: question.messageTs,
    thread_ts: root,
    text: '<@UBOT> ' + question.text,
  }
  let member = true
  let entry: unknown = original
  let lookups = 0
  const connector = await createSlackConnector(settings, () => null, {
    fetchImpl: async (url) => {
      const path = new URL(String(url)).pathname
      if (path === '/api/auth.test') return Response.json(auth)
      if (path === '/api/users.conversations') {
        lookups++
        return Response.json({ ok: true, channels: [{ ...room, is_shared: !member }] })
      }
      assert.equal(path, '/api/conversations.replies')
      return Response.json({ ok: true, messages: [active, entry] })
    },
    onMentionTransport: (transport) => {
      confirm = transport.confirmDirect
    },
  })
  t.after(() => connector.stop())
  assert.ok(confirm)
  assert.equal(await confirm(question), true)
  for (const change of [
    { text: '<@UBOT> A different request' },
    { text: '<@UOWNER> ' + question.text },
    { edited: { ts: stamp(2) } },
    { files: [{}] },
    { bot_id: 'BOTHER', bot_profile: undefined },
    { team: 'TOTHER' },
  ]) {
    entry = { ...original, ...change }
    assert.equal(await confirm(question), false)
  }
  member = false
  entry = original
  await assert.rejects(confirm(question), { code: 'denied' })
  assert.equal(lookups, 8)
})

test('only current joined internal public and private channels are eligible, even on a replay', async () => {
  const ineligible = [
    { is_member: false },
    { is_archived: true },
    { is_shared: true },
    { is_ext_shared: true },
    { is_pending_ext_shared: true },
    { is_org_shared: true },
    { context_team_id: 'TOTHER' },
    { shared_team_ids: ['TTEST', 'TOTHER'] },
    { is_mpim: true },
    { is_im: true },
    { is_shared: undefined },
  ]
  const { reader, calls } = fixture(
    {
      channels: ineligible.map((flags, index) => ({ ...room, id: 'CX' + index, ...flags })),
      response_metadata: { next_cursor: 'abc+/=' },
    },
    { channels: [room, { ...room, id: 'GPRIVATE', name: 'private', is_private: true }] },
    { channels: [{ ...room, is_ext_shared: true }] },
  )
  assert.deepEqual(await reader.channels(signal), [
    { id: 'CTEST', name: 'team' },
    { id: 'GPRIVATE', name: 'private' },
  ])
  assert.equal(calls[0]?.searchParams.get('types'), 'public_channel,private_channel')
  assert.equal(calls[0]?.searchParams.has('user'), false)
  assert.equal(calls[1]?.searchParams.get('cursor'), 'abc+/=')
  await assert.rejects(reader.scan('CX1', window, signal), { code: 'denied' })
  await assert.rejects(reader.replay(location, signal), { code: 'denied' })
  assert.deepEqual(
    calls.map((c) => c.pathname),
    Array(3).fill('/api/users.conversations'),
  )
})

test('an owner-tagged A4 follow-up inside an older busy thread carries just the earlier request from the same agent', async () => {
  const unrelated = Array.from({ length: 115 }, (_, i) => ({
    ...human(i + 10, 'private chatter'),
    thread_ts: root,
  }))
  const other = {
    ...original,
    ts: '1798100002.000001',
    text: '<@UBOT> Unrelated',
    blocks: undefined,
    bot_id: 'BOTHER',
    bot_profile: undefined,
  }
  const { reader, calls } = fixture(
    channels,
    { messages: [], has_more: true, response_metadata: { next_cursor: 'older' } },
    { messages: [active] },
    {
      messages: [active, original, other, ...unrelated],
      response_metadata: { next_cursor: 'follow' },
    },
    { messages: [follow, { ...follow, ts: stamp(2), thread_ts: '1798100001.111111' }] },
  )
  const incoming = await reader.scan('CTEST', window, signal)
  assert.equal(incoming.length, 1)
  const item = incoming[0]!
  assert.equal(item.channelLabel, 'team')
  assert.equal(item.observed, 'owner')
  assert.equal(item.sender, 'bot')
  assert.equal(item.senderId, agent.bot_id)
  assert.equal(item.threadTs, root)
  assert.equal(item.text, follow.text)
  assert.equal(item.followupContext, '* A4 request *`service/api`')
  assert.equal(item.reviewOnly, true)
  assert.equal(item.researchOnly, true)
  assert.equal(item.recovered, false)
  assert.equal(calls[2]?.searchParams.get('cursor'), 'older')
  assert.equal(calls[3]?.searchParams.get('ts'), root)
  assert.equal(calls[4]?.searchParams.get('cursor'), 'follow')
  assert.ok(Number(calls[1]?.searchParams.get('oldest')) < Number(root))
  assert.ok(!JSON.stringify(incoming).includes('private chatter'))
})

test('exact recovery restricts the source to the requested thread, timestamp and installation', async () => {
  const { reader, calls } = fixture(channels, {
    messages: [active, original, follow, { ...follow, ts: stamp(2) }],
  })
  const item = await reader.replay(location, signal)
  assert.equal(item?.messageTs, follow.ts)
  assert.equal(item?.recovered, true)
  assert.equal(item?.observed, 'owner')
  assert.equal(item?.researchOnly, true)
  assert.equal(calls[1]?.searchParams.get('latest'), follow.ts)
  assert.equal(calls[1]?.searchParams.get('inclusive'), 'true')
  for (const changes of [
    { ts: stamp(2) },
    { channel: 'CELSE' },
    { thread_ts: stamp(0) },
    { team: 'TOTHER' },
    { edited: { ts: stamp(2) } },
  ]) {
    const { reader: replay } = fixture(channels, { messages: [{ ...follow, ...changes }] })
    assert.equal(await replay.replay(location, signal), undefined)
  }
})

test('scan includes direct, owner and word-boundary name references without self, edits, cross-team, hidden or unrelated posts', async () => {
  const rejected = [
    { user: 'UOWNER' },
    { user: 'UBOT' },
    { bot_id: auth.bot_id },
    { app_id: settings.appId },
    { team: 'TOTHER' },
    { source_team: 'TOTHER' },
    { bot_profile: { id: 'BBAD', team_id: 'TOTHER' } },
    { channel: 'COTHER' },
    { is_ext_shared_channel: true },
    { is_forwarded: true },
    { hidden: true },
    { deleted_ts: stamp(5) },
    { edited: { ts: stamp(5) } },
    { subtype: 'message_changed' },
    { subtype: 'channel_join' },
    { text: 'Piteserian' },
    { text: 'https://piteser.example.invalid/help' },
    { text: 'unrelated' },
    { ts: '1798505999.999999' },
    { ts: '1798506120.001000' },
  ]
  const direct = human(2, '<@UBOT> help')
  const { reader } = fixture(channels, {
    messages: [
      human(4, '<@UOWNER|Alias> ping'),
      direct,
      human(3, 'Can @PiTeSeR follow up?'),
      direct,
      ...rejected.map((extra, i) => ({ ...human(i + 10, '<@UBOT> ping'), ...extra })),
    ],
  })
  const items = await reader.scan(room.id, window, signal)
  assert.deepEqual(
    items.map((m) => [m.observed, m.text, m.recovered]),
    [
      ['direct', 'help', true],
      ['name', 'Can @PiTeSeR follow up?', false],
      ['owner', '<@UOWNER|Alias> ping', false],
    ],
  )
  assert.ok(items.every((m) => m.reviewOnly && m.researchOnly))
})

test('thread-only follow-ups require a relevant sender and exclude messages aimed at someone else', async () => {
  const reply = (n: number, text: string) => ({ ...agent, ts: stamp(n), thread_ts: root, text })
  const { reader } = fixture(
    channels,
    { messages: [] },
    {
      messages: [
        original,
        reply(1, 'Any updates?'),
        reply(2, '<@UOTHER> what do you think?'),
        { ...human(3, 'Question?'), thread_ts: root },
        reply(4, 'FYI'),
      ],
    },
  )
  const items = await reader.scan(room.id, { ...window, threads: [root], recovered: true }, signal)
  assert.deepEqual(
    items.map((m) => [m.messageTs, m.observed, m.recovered]),
    [[stamp(1), 'thread', true]],
  )
  assert.equal(items[0]?.followupContext, '* A4 request *`service/api`')
  const own = fixture(
    channels,
    { messages: [{ ...active, user: 'UBOT' }] },
    {
      messages: [
        { ...active, user: 'UBOT' },
        { ...human(4, 'Here is the correction'), thread_ts: root },
      ],
    },
  )
  assert.equal((await own.reader.scan(room.id, window, signal))[0]?.observed, 'thread')
})

test('eligible owner and plain-name references qualify only the same sender for follow-ups without supplying context', async () => {
  for (const seed of ['<@UOWNER> Please check', 'Can Piteser verify this?']) {
    const earlier = { ...human(0, seed), ts: '1798100001.000002', thread_ts: root }
    const again = { ...human(2, 'Any updates?'), thread_ts: root }
    const { reader } = fixture(
      channels,
      { messages: [active] },
      {
        messages: [
          active,
          earlier,
          again,
          { ...again, ts: stamp(3), user: 'UOTHER' },
          { ...again, ts: stamp(4), text: '<@UELSE> please check' },
        ],
      },
    )
    const items = await reader.scan(room.id, window, signal)
    assert.deepEqual(
      items.map((m) => [m.messageTs, m.observed, m.followupContext]),
      [[again.ts, 'thread', undefined]],
    )
    const unsafe = fixture(
      channels,
      { messages: [active] },
      { messages: [active, { ...earlier, files: [{}] }, again] },
    )
    assert.deepEqual(await unsafe.reader.scan(room.id, window, signal), [])
  }
})

test('a Piteser reply does not enroll an adjacent bystander in a busy thread', async () => {
  const { reader } = fixture(
    channels,
    { messages: [active] },
    {
      messages: [
        active,
        original,
        { ...human(1, 'Unrelated'), thread_ts: root },
        {
          ...human(2, 'Here is my reply'),
          user: bot.botUserId,
          bot_id: bot.botId,
          thread_ts: root,
        },
        { ...human(3, 'What about me?'), thread_ts: root },
        { ...follow, ts: stamp(4) },
        { ...agent, ts: stamp(5), text: 'Any updates?', thread_ts: root },
      ],
    },
  )
  const items = await reader.scan(room.id, window, signal)
  assert.deepEqual(
    items.map((m) => [m.messageTs, m.observed, m.followupContext]),
    [
      [stamp(4), 'owner', '* A4 request *`service/api`'],
      [stamp(5), 'thread', '* A4 request *`service/api`'],
    ],
  )
})

test('unsafe history content stays in review and never supplies a later private brief', async () => {
  const { reader } = fixture(
    channels,
    { messages: [active] },
    {
      messages: [
        { ...original, text: '<@UBOT> Fallback differs from visible message' },
        { ...follow, files: [{ type: 'doc' }] },
        { ...follow, ts: stamp(2), text: '<@UOWNER> Unrelated fallback' },
      ],
    },
  )
  const items = await reader.scan(room.id, window, signal)
  assert.equal(items.length, 2)
  assert.ok(items.every((m) => m.reviewOnly && !m.researchOnly && !m.followupContext))
})

test('rate limits suppress repeated reads and failed or partial pages do not become empty successful scans', async () => {
  const { reader, calls } = fixture(
    channels,
    new Response(null, { status: 429, headers: { 'Retry-After': '120' } }),
  )
  await assert.rejects(reader.scan(room.id, window, signal), {
    code: 'rate_limited',
    retryAfterMs: 120000,
  })
  await assert.rejects(reader.scan(room.id, window, signal), { code: 'rate_limited' })
  assert.equal(calls.length, 2)
  for (const [code, body] of [
    ['incomplete', { messages: [], has_more: true }],
    ['incomplete', { messages: [{ ts: 'bad' }] }],
    ['denied', { ok: false, error: 'missing_scope' }],
    ['unavailable', new Error('sensitive details')],
  ] as const) {
    const { reader: other } = fixture(channels, body)
    await assert.rejects(
      other.scan(room.id, window, signal),
      (e) => e instanceof SlackHistoryError && e.code === code && !e.message.includes('sensitive'),
    )
  }
  const repeat = { messages: [], response_metadata: { next_cursor: 'repeat' } }
  const loop = fixture(channels, repeat, repeat)
  await assert.rejects(loop.reader.scan(room.id, window, signal), { code: 'incomplete' })
})

test('a visible rich-text recipient missing from the fallback is recovered only for human review', async () => {
  const { reader } = fixture(
    channels,
    { messages: [active] },
    { messages: [{ ...follow, text: undefined }] },
  )
  const [request] = await reader.scan(room.id, window, signal)
  assert.equal(request?.observed, 'owner')
  assert.match(request?.text ?? '', /^<@UOWNER>/)
  assert.equal(request?.reviewOnly, true)
  assert.equal(request?.researchOnly, undefined)
})

test('busy channels still complete their current window and bound discovery of older roots', async () => {
  const pages = Array.from({ length: 4 }, (_, page) => ({
    response_metadata: { next_cursor: 'next-' + page },
    messages: Array.from({ length: 200 }, (_, offset) => {
      const n = 800 - page * 200 - offset
      return n > 190
        ? human(n, n === 191 ? 'Piteser in a busy channel' : 'other')
        : { ...human(n, 'old'), ts: String(1798450000 + n) + '.000000' }
    }),
  }))
  const { reader, calls } = fixture(channels, ...pages)
  const items = await reader.scan(room.id, window, signal)
  assert.deepEqual(
    items.map((m) => m.messageTs),
    [stamp(191)],
  )
  assert.equal(calls.length, 5)
})

test('15-result pages stop optional older discovery without starving the current window', async () => {
  const discovery = Array.from({ length: 10 }, (_, page) => ({
    response_metadata: { next_cursor: 'older-' + page },
    messages: Array.from({ length: 15 }, (_, index) => {
      const n = page * 15 + index
      return n === 0
        ? human(1, '<@UOWNER> Please check')
        : { ...human(n, 'other'), ts: String(1798400000 - n) + '.000000' }
    }),
  }))
  const { reader, calls } = fixture(channels, ...discovery)
  const items = await reader.scan(room.id, window, signal)
  assert.deepEqual(
    items.map((m) => m.messageTs),
    [stamp(1)],
  )
  assert.equal(calls.length, 11)

  const required = Array.from({ length: 11 }, (_, page) => ({
    response_metadata: { next_cursor: page < 10 ? 'current-' + page : '' },
    messages: Array.from({ length: 15 }, (_, index) => {
      const n = 165 - page * 15 - index
      return human(n, n === 1 ? 'Piteser, please check' : 'other')
    }),
  }))
  const busy = fixture(channels, ...required)
  const result = await busy.reader.scan(room.id, window, signal)
  assert.deepEqual(
    result.map((m) => m.messageTs),
    [stamp(1)],
  )
  assert.equal(busy.calls.length, 12)
})

test('only required message pages with a valid continuation past the limit signal overflow', async () => {
  const backlog = Array.from({ length: 40 }, (_, page) => ({
    response_metadata: { next_cursor: 'more-' + page },
    messages: Array.from({ length: 15 }, (_, i) => human(600 - page * 15 - i, 'other')),
  }))
  const roots = fixture(channels, ...backlog)
  await assert.rejects(roots.reader.scan(room.id, window, signal), { code: 'overflow' })
  assert.equal(roots.calls.length, 41)

  const replies = fixture(
    channels,
    { messages: [{ ...active, latest_reply: stamp(601) }] },
    ...backlog.toReversed().map((page) => ({
      ...page,
      messages: page.messages.toReversed().map((reply) => ({ ...reply, thread_ts: root })),
    })),
  )
  await assert.rejects(replies.reader.scan(room.id, window, signal), { code: 'overflow' })
  assert.equal(replies.calls.length, 42)

  const membership = fixture(
    ...backlog.slice(0, 10).map(({ response_metadata }) => ({
      ...channels,
      response_metadata,
    })),
  )
  await assert.rejects(membership.reader.channels(signal), { code: 'incomplete' })
})

test('old tracked threads cannot starve recovery when there are more than 32 of them', async () => {
  const threads = Array.from({ length: 50 }, (_, n) => String(1791000000 + n) + '.000000')
  const { reader, calls } = fixture(
    channels,
    { messages: [human(1, '<@UOWNER> New post')] },
    ...Array.from({ length: 24 }, () => ({ messages: [] })),
  )
  const items = await reader.scan(room.id, { ...window, threads }, signal)
  assert.deepEqual(
    items.map((m) => m.observed),
    ['owner'],
  )
  assert.deepEqual(
    calls.slice(2).map((c) => c.searchParams.get('ts')),
    threads.slice(-24).reverse(),
  )
})

test('a very long thread can recover recent references without inventing context across a gap', async () => {
  for (const [pages, perPage] of [
    [3, 200],
    [10, 15],
  ] as const) {
    const backlog = Array.from({ length: pages }, (_, page) => ({
      response_metadata: { next_cursor: 'more-' + page },
      messages: Array.from({ length: perPage }, (_, i) => ({
        ...original,
        ts: String(1798100001 + page * perPage + i) + '.000000',
      })),
    }))
    const parent = { ...original, ts: root }
    const { reader, calls } = fixture(channels, ...backlog, { messages: [parent, follow] })
    const request = await reader.replay(location, signal)
    assert.equal(request?.messageTs, follow.ts)
    assert.equal(request.followupContext, undefined)
    assert.equal(calls.at(-1)?.searchParams.get('oldest'), follow.ts)
  }
})
