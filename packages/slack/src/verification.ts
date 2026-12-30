import { deadlineSignal } from '@piteser/core/deadlines'
import {
  slackReportPeriod,
  slackVerification,
  slackVerificationTarget,
  type SlackVerifier,
} from '@piteser/core'
import { z } from 'zod'
import type { SlackSettings } from './config.ts'

const envelope = z.object({ ok: z.boolean(), error: z.string().optional() })
const denied = new Set([
  'channel_not_found',
  'not_in_channel',
  'missing_scope',
  'no_permission',
  'access_denied',
  'restricted_action',
])
class NoAccess extends Error {}

const info = z.object({
  channel: z.object({
    id: z.string(),
    name: z.string(),
    is_member: z.boolean(),
    is_archived: z.boolean(),
    context_team_id: z.string().optional(),
  }),
})
const pageSize = 100
const maxPages = 3
const history = z.object({
  messages: z
    .array(z.looseObject({ type: z.string(), ts: z.string().regex(/^\d{10}\.\d{6}$/) }))
    .max(pageSize),
  has_more: z.boolean(),
  response_metadata: z.object({ next_cursor: z.string().max(2048).optional() }).optional(),
})
const header = z.object({
  type: z.literal('header'),
  text: z.object({ type: z.literal('plain_text'), text: z.string() }),
})
const original = z.object({
  type: z.literal('message'),
  bot_id: z.string(),
  bot_profile: z
    .object({
      id: z.string(),
      team_id: z.string().optional(),
      deleted: z.literal(false).optional(),
    })
    .optional(),
  team: z.string().optional(),
  source_team: z.string().optional(),
  user_team: z.string().optional(),
  channel: z.string().optional(),
  subtype: z.literal('bot_message').optional(),
  thread_ts: z.string().optional(),
  hidden: z.literal(false).optional(),
  edited: z.never().optional(),
  deleted_ts: z.never().optional(),
  is_share: z.literal(false).optional(),
  is_forwarded: z.literal(false).optional(),
  attachments: z.array(z.never()).optional(),
  files: z.array(z.never()).optional(),
  text: z.string().optional(),
  blocks: z.array(z.unknown()).optional(),
})
const link = z.object({ channel: z.string(), permalink: z.string() })

function matchesReport(message: z.infer<typeof original>, title: string, period?: string) {
  const heading = header.safeParse(message.blocks?.[0]).data?.text.text
  if (heading !== undefined && heading !== title) return false
  const text = message.text ?? ''
  if (!period) return heading === title || text.split('\n', 1)[0]?.trimEnd() === title
  // Some reports put the period in the first context block and repeat it in
  // the plain-text fallback. A matching title alone can be a stale retry.
  const expected = title + ' ' + period
  return text.startsWith(expected) && /^(?:$|[,\n])/.test(text.slice(expected.length))
}

// The only outbound selectors are an approved channel, one local day,
// Slack's own pagination cursor and a matching message timestamp.
export function slackVerifier(
  { teamId, botToken }: SlackSettings,
  fetchImpl: typeof fetch = globalThis.fetch,
): SlackVerifier<AbortSignal> {
  return async (input, signal) => {
    signal.throwIfAborted()
    const target = slackVerificationTarget.parse(input)
    const { channelId, channel, botId, title, date, offsetMinutes } = target
    const period = slackReportPeriod(target)
    const deadline = AbortSignal.any([signal, deadlineSignal(12000)])
    async function get(
      method: 'conversations.info' | 'conversations.history' | 'chat.getPermalink',
      params: Record<string, string> = {},
    ) {
      deadline.throwIfAborted()
      const query = new URLSearchParams({ channel: channelId, ...params })
      const response = await fetchImpl('https://slack.com/api/' + method + '?' + query, {
        method: 'GET',
        headers: { authorization: 'Bearer ' + botToken },
        redirect: 'error',
        signal: deadline,
      })
      if (response.status === 401 || response.status === 403) throw new NoAccess()
      if (!response.ok) throw new Error()
      const body: unknown = await response.json()
      deadline.throwIfAborted()
      const { ok, error } = envelope.parse(body)
      if (!ok && error && denied.has(error)) throw new NoAccess()
      if (!ok) throw new Error()
      return body
    }

    try {
      const { channel: room } = info.parse(await get('conversations.info'))
      if (
        room.id !== channelId ||
        room.name !== channel ||
        !room.is_member ||
        room.is_archived ||
        (room.context_team_id !== undefined && room.context_team_id !== teamId)
      )
        return { ...target, status: 'no_access' }

      const start = Date.parse(date + 'T00:00:00Z') / 1000 - offsetMinutes * 60
      const end = start + 86400
      let messageTs: string | undefined
      let cursor = ''
      for (let page = 1; page <= maxPages; page++) {
        const result = history.parse(
          await get('conversations.history', {
            oldest: String(start),
            latest: String(end - 1) + '.999999',
            inclusive: 'true',
            limit: String(pageSize),
            ...(cursor ? { cursor } : {}),
          }),
        )
        for (const item of result.messages) {
          const time = Number(item.ts)
          if (time < start || time >= end || item.bot_id !== botId) continue
          const parsed = original.safeParse(item)
          if (!parsed.success) continue
          const m = parsed.data
          if (
            (m.thread_ts !== undefined && m.thread_ts !== item.ts) ||
            (m.channel !== undefined && m.channel !== channelId) ||
            (m.bot_profile && m.bot_profile.id !== botId) ||
            [m.team, m.source_team, m.user_team, m.bot_profile?.team_id].some(
              (t) => t !== undefined && t !== teamId,
            )
          )
            continue
          if (!matchesReport(m, title, period)) continue
          if (messageTs) return { ...target, status: 'ambiguous' }
          messageTs = item.ts
        }
        // A partial page can hide a second match. Never promote a candidate
        // to a receipt until the entire time window has been exhausted.
        const next = result.response_metadata?.next_cursor
        if (!next && !result.has_more) break
        if (!next || next === cursor || page === maxPages)
          return { ...target, status: 'incomplete' }
        cursor = next
      }
      if (!messageTs) return { ...target, status: 'not_found' }
      const response = link.parse(await get('chat.getPermalink', { message_ts: messageTs }))
      if (response.channel !== channelId) return { ...target, status: 'unavailable' }
      return slackVerification.parse({
        ...target,
        status: 'verified',
        messageTs,
        permalink: response.permalink,
      })
    } catch (error) {
      signal.throwIfAborted()
      return { ...target, status: error instanceof NoAccess ? 'no_access' : 'unavailable' }
    }
  }
}
