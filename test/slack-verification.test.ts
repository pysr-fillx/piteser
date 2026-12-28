import assert from 'node:assert/strict'
import { test } from 'node:test'
import { slackVerifier } from '@piteser/slack'
import { slackReportPeriod } from '@piteser/core'
import { settings } from '../demo/fixture.ts'

const target = {
  channelId: 'CTEST',
  channel: 'project-notices',
  botId: 'BREPORT',
  title: 'Weekly analytics',
  date: '2026-12-28',
  offsetMinutes: 420,
  period: 'previous_week' as const,
}
const room = {
  id: target.channelId,
  name: target.channel,
  is_member: true,
  is_archived: false,
  context_team_id: settings.teamId,
}
const info = { ok: true, channel: room }
const post = {
  type: 'message',
  bot_id: target.botId,
  bot_profile: { id: target.botId, team_id: settings.teamId },
  text: 'Weekly analytics Mon 2026-12-21 to Sun 2026-12-27\nPrivate report',
  ts: '1798390800.000000',
}
const receipt = {
  ok: true,
  channel: target.channelId,
  permalink: 'https://example.slack.com/archives/CTEST/p1798390800000000',
}
function page(messages: unknown[], cursor = '') {
  return {
    ok: true,
    messages,
    has_more: Boolean(cursor),
    response_metadata: { next_cursor: cursor },
  }
}
async function run(...replies: unknown[]) {
  const calls: Request[] = []
  const verify = slackVerifier(settings, async (input, init) => {
    calls.push(new Request(input, init))
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    return reply instanceof Response ? reply : Response.json(reply)
  })
  const result = await verify(target, new AbortController().signal)
  for (const request of calls) {
    assert.equal(request.method, 'GET')
    assert.equal(request.redirect, 'error')
    assert.equal(request.headers.get('authorization'), 'Bearer ' + settings.botToken)
    assert.equal(request.body, null)
    const url = new URL(request.url)
    assert.equal(url.origin, 'https://slack.com')
    assert.equal(url.searchParams.get('channel'), target.channelId)
    assert.ok(!request.url.includes(settings.botToken))
  }
  return { result, urls: calls.map((request) => new URL(request.url)) }
}

test('Slack proof scans the approved local day and returns one validated receipt without report text', async () => {
  const cursor = 'opaque+/=='
  const { result, urls } = await run(info, page([], cursor), page([post]), receipt)
  assert.deepEqual(result, {
    ...target,
    status: 'verified',
    messageTs: post.ts,
    permalink: receipt.permalink,
  })
  assert.deepEqual(
    urls.map((url) => url.pathname),
    [
      '/api/conversations.info',
      '/api/conversations.history',
      '/api/conversations.history',
      '/api/chat.getPermalink',
    ],
  )
  const query = {
    channel: target.channelId,
    oldest: '1798390800',
    latest: '1798477199.999999',
    inclusive: 'true',
    limit: '100',
  }
  assert.deepEqual(Object.fromEntries(urls[1]!.searchParams), query)
  assert.deepEqual(Object.fromEntries(urls[2]!.searchParams), { ...query, cursor })
  assert.deepEqual(Object.fromEntries(urls[3]!.searchParams), {
    channel: target.channelId,
    message_ts: post.ts,
  })
})

test('a weekly report requires the previous Monday through Sunday, even across New Year', async () => {
  assert.equal(
    slackReportPeriod({ ...target, date: '2027-01-04' }),
    'Mon 2026-12-28 to Sun 2027-01-03',
  )
  const blocks = [{ type: 'header', text: { type: 'plain_text', text: target.title } }]
  for (const text of [
    'Weekly analytics failed',
    'Weekly analytics Mon 2026-12-14 to Sun 2026-12-20, Asia/Seoul',
    'Weekly analytics Mon 2026-12-21 to Sun 2026-12-27 failed',
  ]) {
    assert.equal((await run(info, page([{ ...post, blocks, text }]))).result.status, 'not_found')
  }
  const text = 'Weekly analytics Mon 2026-12-21 to Sun 2026-12-27, Asia/Seoul'
  assert.equal(
    (await run(info, page([{ ...post, blocks, text }]), receipt)).result.status,
    'verified',
  )
})

test('a leading Block Kit header identifies a matching top-level bot post with replies', async () => {
  const message = {
    ...post,
    subtype: 'bot_message',
    text: 'Report ready',
    thread_ts: post.ts,
    blocks: [{ type: 'header', text: { type: 'plain_text', text: target.title } }],
  }
  const replies = [info, page([message]), receipt]
  const verify = slackVerifier(settings, async () => Response.json(replies.shift()))
  const result = await verify({ ...target, period: undefined }, new AbortController().signal)
  assert.equal(result.status, 'verified')
})

test('the Slack lookup checks membership, workspace, name and ID before reading history', async () => {
  for (const change of [
    { is_member: false },
    { is_archived: true },
    { id: 'COTHER' },
    { name: 'renamed' },
    { context_team_id: 'TOTHER' },
  ]) {
    const { result, urls } = await run({ ok: true, channel: { ...room, ...change } })
    assert.deepEqual(result, { ...target, status: 'no_access' })
    assert.equal(urls.length, 1)
  }
})

test('lookalikes, replies, forwards, edits and posts from another local day cannot prove delivery', async () => {
  const noise = [
    { user: 'UHUMAN', bot_id: undefined },
    { bot_id: 'BOTHER' },
    { bot_profile: { id: 'BOTHER' } },
    { team: 'TOTHER' },
    { channel: 'COTHER' },
    { thread_ts: '1798390800.000001' },
    { thread_ts: '' },
    { text: 'Re: Weekly analytics' },
    { text: 'Weekly analyticsExtra' },
    { type: 'file' },
    { subtype: 'message_deleted' },
    { deleted_ts: post.ts },
    { edited: {} },
    { hidden: true },
    { attachments: [{ is_share: true }] },
    { is_share: true },
    { is_forwarded: true },
    { files: [{}] },
    { ts: '1798390799.999999' },
    { ts: '1798477200.000000' },
  ].map((change) => ({ ...post, ...change }))
  const { result, urls } = await run(info, page(noise))
  assert.deepEqual(result, { ...target, status: 'not_found' })
  assert.equal(urls.length, 2)
})

test('another candidate or an incomplete scan suppresses the receipt', async () => {
  const more = page([post], 'cursor')
  const duplicate = await run(info, more, page([{ ...post, ts: '1798477199.999999' }]))
  assert.equal(duplicate.result.status, 'ambiguous')
  assert.equal(duplicate.urls.length, 3)
  for (const remaining of [
    [{ ...more, response_metadata: {} }],
    [more, page([], 'cursor')],
    [more, page([], 'second'), page([], 'third')],
  ]) {
    const { result, urls } = await run(info, ...remaining)
    assert.deepEqual(result, { ...target, status: 'incomplete' })
    assert.equal(urls.length, remaining.length + 1)
  }
})

test('a receipt must identify the same Slack message and channel', async () => {
  for (const reply of [
    { ...receipt, channel: 'COTHER' },
    { ...receipt, permalink: receipt.permalink.replace('CTEST', 'COTHER') },
    { ...receipt, permalink: receipt.permalink.replace('slack.com', 'slack.com.example') },
    { ...receipt, permalink: receipt.permalink + '1' },
    { ...receipt, permalink: receipt.permalink + '?thread_ts=' + post.ts },
    { ok: false, error: 'message_not_found' },
  ]) {
    assert.deepEqual((await run(info, page([post]), reply)).result, {
      ...target,
      status: 'unavailable',
    })
  }
})

test('missing permissions, rate limits, malformed results and failures are distinct from absence and never retried', async () => {
  for (const failure of [
    new Response(null, { status: 429 }),
    new Response(null, { status: 502 }),
    new Error('private data'),
    { ok: false, error: 'ratelimited' },
    { ok: true, messages: [post] },
    { ...page([post]), ok: false },
    page([{ ts: 'bad' }]),
  ]) {
    const { result, urls } = await run(info, failure)
    assert.deepEqual(result, { ...target, status: 'unavailable' })
    assert.equal(urls.length, 2)
  }
  for (const error of ['missing_scope', 'channel_not_found', 'not_in_channel']) {
    assert.deepEqual((await run(info, { ok: false, error })).result, {
      ...target,
      status: 'no_access',
    })
  }
})

test('aborting the Board run stops Slack pagination and propagates cancellation', async () => {
  const controller = new AbortController()
  let count = 0
  const verify = slackVerifier(settings, async () => {
    if (++count === 1) return Response.json(info)
    controller.abort()
    return Response.json(page([post], 'next'))
  })
  await assert.rejects(verify(target, controller.signal), { name: 'AbortError' })
  await assert.rejects(verify(target, controller.signal), { name: 'AbortError' })
  assert.equal(count, 2)
})
