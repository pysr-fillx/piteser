import { deadlineSignal } from '@piteser/core/deadlines'
import { slackMention, slackUserTag, type SlackHistory, type SlackMention } from '@piteser/core'
import { slackOrder } from '@piteser/core/operations/routing'
import type { webApi } from '@slack/bolt'
import { z } from 'zod'
import type { SlackSettings } from './config.ts'
import { channelSender, historyMessage, historyText } from './router.ts'

type Failure = 'denied' | 'incomplete' | 'overflow' | 'rate_limited' | 'unavailable'
export class SlackHistoryError extends Error {
  readonly code: Failure
  readonly retryAfterMs: number

  constructor(code: Failure, retryAfterMs = 0) {
    super('Slack history: ' + code)
    this.code = code
    this.retryAfterMs = retryAfterMs
  }
}

type Identity = { botId: string; botUserId: string }
type Room = { id: string; name: string }
type Method = 'users.conversations' | 'conversations.history' | 'conversations.replies'
const limit = 200
const page = z.object({
  has_more: z.boolean().optional(),
  response_metadata: z.object({ next_cursor: z.string().max(2048).optional() }).optional(),
})
const envelope = z.object({ ok: z.boolean(), error: z.string().optional() })
const timestamp = slackMention.shape.messageTs
const post = z.looseObject({
  ts: timestamp,
  thread_ts: timestamp.optional(),
  latest_reply: timestamp.optional(),
  reply_count: z.int().nonnegative().optional(),
})
type Post = z.output<typeof post>
const messages = page.extend({ messages: z.array(post).max(limit) })
const rooms = page.extend({ channels: z.array(z.unknown()).max(limit) })
// users.conversations without a user selector lists the app's memberships.
// Unlike conversations.info these objects typically omit is_member.
const room = z.object({
  id: slackMention.shape.channelId,
  name: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[^<>\p{Cc}\p{Bidi_Control}]+$/u),
  is_member: z.literal(true).optional(),
  is_im: z.literal(false).optional(),
  is_mpim: z.literal(false).optional(),
  is_archived: z.literal(false),
  is_shared: z.literal(false),
  is_ext_shared: z.literal(false),
  is_pending_ext_shared: z.literal(false).optional(),
  is_org_shared: z.literal(false).optional(),
  context_team_id: z.string().optional(),
  shared_team_ids: z.array(z.string()).optional(),
})
const denied = new Set([
  'channel_not_found',
  'not_in_channel',
  'missing_scope',
  'invalid_auth',
  'token_revoked',
  'no_permission',
  'access_denied',
])
const lookback = 14 * 86400000
const discoveryRoots = 600
const discoveryPages = 10
// A workspace may return only 15 messages per page. Allow up to 600
// messages at that page size when finishing the required time window.
const windowPages = 40
const olderThreads = 24
const reference = /(?<![\p{L}\p{N}_])piteser(?![\p{L}\p{N}_])/iu
const followup =
  /[?？]|\b(?:please|can you|could you|any update|following up|follow[- ]?up|still waiting)\b|รบกวน|ช่วย|ได้ไหม/iu

function dateKey(ms: number, end: boolean) {
  return (
    String(Math.floor(ms / 1000)) + '.' + String(ms % 1000).padStart(3, '0') + (end ? '999' : '000')
  )
}

// Provide the coordinator with a bounded sequence of this sender's earlier
// receipts in this thread. The adapter verifies authorship and visibility.
// The coordinator owns decisions about splits, continuity and delegation.
function select(
  posts: Post[],
  room: Room,
  identity: Identity & Pick<SlackSettings, 'teamId' | 'appId' | 'ownerId'>,
  threadTs: string,
  from: string,
  through: string,
  recovered: boolean,
) {
  const matches: SlackMention[] = []
  // Participation is explicit. A Piteser reply in a busy thread doesn't
  // establish that the immediately preceding participant was its recipient.
  const participants = new Set<string>()
  const context = new Map<string, NonNullable<SlackMention['historyContext']>>()
  let botRoot = false
  const { teamId, appId, ownerId, botUserId } = identity
  for (const raw of posts.sort((a, b) => slackOrder(a.ts).localeCompare(slackOrder(b.ts)))) {
    if (
      slackOrder(raw.ts) < slackOrder(threadTs) ||
      slackOrder(raw.ts) > slackOrder(through) ||
      (raw.thread_ts ?? raw.ts) !== threadTs
    )
      continue
    const m = historyMessage.safeParse(raw).data
    if (!m || (m.channel && m.channel !== room.id)) continue
    if (m.user === botUserId || m.bot_id === identity.botId) {
      if (m.ts === threadTs) botRoot = true
      continue
    }
    const sender = channelSender(m, identity)
    if (!sender?.senderId || sender.sender === 'owner') continue
    const visible = historyText(m.text, m.blocks)
    const text = visible?.text ?? m.text
    if (!text.trim()) continue
    const tags = [...text.matchAll(slackUserTag)]
    const direct = tags.find((tag) => tag[1] === botUserId)
    const author = sender.sender + ':' + sender.senderId
    const prior = context.get(author) ?? []
    const addressed = botRoot || participants.has(author)
    let observed: SlackMention['observed']
    if (direct) observed = 'direct'
    else if (tags.some((tag) => tag[1] === ownerId)) observed = 'owner'
    else if (reference.test(text.replace(/<[^<>]*>|https?:\/\/\S+/gu, ' '))) observed = 'name'
    else if (addressed && tags.length === 0 && (botRoot || followup.test(text))) observed = 'thread'
    else continue

    const eligible =
      visible?.verified &&
      !m.files?.length &&
      !m.attachments?.length &&
      m.subtype !== 'file_share' &&
      !/\p{Cf}|&lt;@|^\s*>/mu.test(text)
    const normalized = slackMention.safeParse({
      teamId,
      appId,
      ...sender,
      channelId: room.id,
      channelLabel: room.name,
      eventId: 'history:' + room.id + ':' + m.ts,
      originalText: m.text,
      messageTs: m.ts,
      threadTs,
      observed,
      recovered: recovered || observed === 'direct',
      reviewOnly: true,
      ...(eligible ? { researchOnly: true } : {}),
      // An inspected empty window must not fall back to stale stored text.
      historyContext: prior,
      text: (direct ? text.replace(direct[0], '').trim() : text)
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&'),
    }).data
    // An ineligible message is an explicit boundary. Dropping it entirely
    // would let an unrelated earlier question become the new context.
    const entry = {
      messageTs: m.ts,
      observed,
      ...(normalized?.researchOnly && normalized.text.length <= 4000
        ? { text: normalized.text }
        : {}),
    }
    context.set(author, [...prior.slice(-31), entry])
    if (!normalized) continue
    if (normalized.researchOnly && observed !== 'thread') participants.add(author)
    if (slackOrder(m.ts) >= slackOrder(from)) matches.push(normalized)
  }
  return matches
}

export function slackHistory(
  settings: SlackSettings,
  bot: Identity,
  fetchImpl: webApi.FetchFunction = globalThis.fetch,
  lifetime: AbortSignal = new AbortController().signal,
): SlackHistory<AbortSignal> {
  const { teamId, appId, ownerId, botToken } = settings
  const identity = { teamId, appId, ownerId, botUserId: bot.botUserId, botId: bot.botId }
  let membership = new Map<string, Room>()
  let expires = 0
  const pauses = new Map<Method, number>()

  async function get(method: Method, params: Record<string, string>, signal: AbortSignal) {
    signal.throwIfAborted()
    lifetime.throwIfAborted()
    const remaining = (pauses.get(method) ?? 0) - Date.now()
    if (remaining > 0) throw new SlackHistoryError('rate_limited', remaining)
    try {
      const response = await fetchImpl(
        'https://slack.com/api/' + method + '?' + new URLSearchParams(params),
        {
          method: 'GET',
          signal: AbortSignal.any([lifetime, signal, deadlineSignal(12000)]),
          redirect: 'error',
          headers: { authorization: 'Bearer ' + botToken },
        },
      )
      const body: unknown = response.ok ? await response.json() : undefined
      signal.throwIfAborted()
      lifetime.throwIfAborted()
      const result = envelope.safeParse(body).data
      const error = result && !result.ok ? result.error : undefined
      if (response.status === 429 || error === 'ratelimited') {
        const retry = Number(response.headers.get('retry-after'))
        const delay = Number.isFinite(retry) && retry > 0 ? Math.ceil(retry) * 1000 : 60000
        pauses.set(method, Date.now() + delay)
        throw new SlackHistoryError('rate_limited', delay)
      }
      if (response.status === 401 || response.status === 403 || (error && denied.has(error)))
        throw new SlackHistoryError('denied')
      if (method === 'conversations.replies' && error === 'thread_not_found')
        return { messages: [] }
      if (!response.ok || !result?.ok) throw new SlackHistoryError('unavailable')
      return body
    } catch (error) {
      signal.throwIfAborted()
      lifetime.throwIfAborted()
      if (error instanceof SlackHistoryError) throw error
      throw new SlackHistoryError('unavailable')
    }
  }

  // Never mark a window complete if Slack returned only part of it.
  async function* pages<T extends z.output<typeof page>>(
    method: Method,
    params: Record<string, string>,
    schema: z.ZodType<T>,
    signal: AbortSignal,
  ) {
    const seen = new Set<string>()
    let cursor = ''
    const maxPages = method === 'users.conversations' ? discoveryPages : windowPages
    for (let i = 0; i < maxPages; i++) {
      const raw = await get(
        method,
        { ...params, limit: String(limit), ...(cursor ? { cursor } : {}) },
        signal,
      )
      const data = schema.safeParse(raw).data
      if (!data) throw new SlackHistoryError('incomplete')
      const next = data.response_metadata?.next_cursor
      if ((!next && data.has_more) || (next && seen.has(next)))
        throw new SlackHistoryError('incomplete')
      yield data
      if (!next) return
      seen.add(next)
      cursor = next
    }
    // Only time-bounded message queries can be retried with a smaller window.
    throw new SlackHistoryError(method === 'users.conversations' ? 'incomplete' : 'overflow')
  }
  async function channels(signal: AbortSignal) {
    expires = 0
    const joined = new Map<string, Room>()
    const params = { types: 'public_channel,private_channel', exclude_archived: 'true' }
    for await (const result of pages('users.conversations', params, rooms, signal)) {
      for (const raw of result.channels) {
        const entry = room.safeParse(raw).data
        if (
          !entry ||
          (entry.context_team_id && entry.context_team_id !== teamId) ||
          entry.shared_team_ids?.some((team) => team !== teamId)
        )
          continue
        joined.set(entry.id, { id: entry.id, name: entry.name })
      }
    }
    expires = Date.now() + 300000
    membership = joined
    return [...joined.values()].map((item) => ({ ...item }))
  }
  async function joined(channelId: string, signal: AbortSignal, refresh = false) {
    if (refresh || Date.now() >= expires) await channels(signal)
    const member = membership.get(channelId)
    if (!member) throw new SlackHistoryError('denied')
    return member
  }
  async function thread(
    channel: Room,
    ts: string,
    from: string,
    through: string,
    recovered: boolean,
    signal: AbortSignal,
  ) {
    const params = { channel: channel.id, ts, latest: through, inclusive: 'true' }
    const posts = new Map<string, Post>()
    let count = 0
    let reachedWindow = false
    for await (const result of pages('conversations.replies', params, messages, signal)) {
      count++
      if (result.messages.length && slackOrder(result.messages.at(-1)!.ts) >= slackOrder(from))
        reachedWindow = true
      for (const msg of result.messages) posts.set(msg.ts, msg)
      // Replies arrive oldest first. Jump over very long backlogs to avoid
      // letting old traffic block new mentions or an exact replay. Never
      // attach a prior message across a gap we could not inspect.
      if (
        (count >= discoveryPages || posts.size >= discoveryRoots) &&
        !reachedWindow &&
        result.response_metadata?.next_cursor
      ) {
        posts.clear()
        for await (const current of pages(
          'conversations.replies',
          { ...params, oldest: from },
          messages,
          signal,
        )) {
          for (const msg of current.messages) {
            if (slackOrder(msg.ts) >= slackOrder(from)) posts.set(msg.ts, msg)
          }
        }
        break
      }
    }
    return select([...posts.values()], channel, identity, ts, from, through, recovered)
  }
  return {
    channels,
    async scan(channelId, { since, until, threads, recovered }, signal) {
      if (
        !Number.isSafeInteger(since) ||
        !Number.isSafeInteger(until) ||
        since < 0 ||
        until < since
      )
        throw new SlackHistoryError('incomplete')
      const member = await joined(channelId, signal)
      const from = dateKey(since, false)
      const through = dateKey(until, true)
      const oldest = dateKey(Math.max(0, Math.min(since, until - lookback)), false)
      const tracked = new Set(threads.filter((ts) => timestamp.safeParse(ts).success))
      const active = new Set<string>()
      const matches = new Map<string, SlackMention>()
      const params = { channel: channelId, oldest, latest: through, inclusive: 'true' }
      // Newest first. Discover recently active parents up to 14 days or
      // 600 roots / 10 pages back. Always finish the current window even in a busy
      // channel, or fail the scan so its checkpoint doesn't move.
      let roots = 0
      let count = 0
      let reachedOlder = false
      history: for await (const result of pages(
        'conversations.history',
        params,
        messages,
        signal,
      )) {
        count++
        if (result.messages.length && slackOrder(result.messages.at(-1)!.ts) < slackOrder(from))
          reachedOlder = true
        for (const msg of result.messages) {
          if (
            (msg.thread_ts && msg.thread_ts !== msg.ts) ||
            slackOrder(msg.ts) < slackOrder(oldest) ||
            slackOrder(msg.ts) > slackOrder(through)
          )
            continue
          if (++roots > discoveryRoots && slackOrder(msg.ts) < slackOrder(from)) break history
          tracked.delete(msg.ts)
          if (msg.latest_reply ? slackOrder(msg.latest_reply) >= slackOrder(from) : msg.reply_count)
            active.add(msg.ts)
          if (slackOrder(msg.ts) < slackOrder(from)) continue
          for (const item of select([msg], member, identity, msg.ts, from, through, recovered))
            matches.set(item.messageTs, item)
        }
        if ((roots >= discoveryRoots || count >= discoveryPages) && reachedOlder) break
      }
      // Existing threads beyond discovery have no latest_reply summary.
      // Check the 24 most recent separately, independent of active parents.
      const older = [...tracked]
        .sort((a, b) => slackOrder(b).localeCompare(slackOrder(a)))
        .slice(0, olderThreads)
      for (const ts of [...active, ...older]) {
        for (const item of await thread(member, ts, from, through, recovered, signal))
          matches.set(item.messageTs, item)
      }
      return [...matches.values()].sort((a, b) =>
        slackOrder(a.messageTs).localeCompare(slackOrder(b.messageTs)),
      )
    },
    async replay({ channelId, threadTs, messageTs }, signal) {
      if (
        !timestamp.safeParse(threadTs).success ||
        !timestamp.safeParse(messageTs).success ||
        slackOrder(messageTs) < slackOrder(threadTs)
      )
        return
      const member = await joined(channelId, signal, true)
      const items = await thread(member, threadTs, messageTs, messageTs, true, signal)
      return items.find((item) => item.messageTs === messageTs)
    },
  }
}
