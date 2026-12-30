import { deadlineSignal } from '@piteser/core/deadlines'
import { slackMention } from '@piteser/core'
import type { webApi } from '@slack/bolt'
import { z } from 'zod'
import type { SlackSettings } from './config.ts'

export type DirectoryAccess = { people: boolean; channels: boolean }
const methods = { user: 'users.info', bot: 'bots.info', channel: 'conversations.info' }
type Kind = keyof typeof methods
const envelope = z.object({ ok: z.boolean(), error: z.string().optional() })
const entry = z.object({
  id: z.string(),
  team_id: z.string().optional(),
  name: z.string().optional(),
  deleted: z.literal(false).optional(),
})
const userInfo = z.object({
  user: entry.extend({
    team_id: z.string(),
    real_name: z.string().optional(),
    profile: z
      .object({
        team: z.string().optional(),
        display_name: z.string().optional(),
        real_name: z.string().optional(),
      })
      .optional(),
  }),
})
const botInfo = z.object({ bot: entry })
const channelInfo = z.object({
  channel: entry.extend({ context_team_id: z.string().optional() }),
})

function label(...names: (string | undefined)[]) {
  for (const name of names) {
    const text = name?.replace(/\s+/g, ' ').trim()
    if (text && text.length <= 100 && !/[<>\p{Cc}\p{Bidi_Control}]/u.test(text)) return text
  }
}

// The connector owns the cache, so labels never cross installations. No profile
// data other than a short display string leaves the adapter.
export function slackDirectory(
  { teamId, botToken }: SlackSettings,
  access: DirectoryAccess,
  fetchImpl: webApi.FetchFunction,
  signal: AbortSignal,
) {
  const cache = new Map<string, { value: string | undefined; until: number }>()
  const pending = new Map<string, Promise<string | undefined>>()
  const paused = new Map<string, number>()
  const waiting: (() => void)[] = []
  let active = 0

  async function read(id: string, kind: Kind) {
    const method = methods[kind]
    if (signal.aborted || (paused.get(method) ?? 0) > Date.now()) return
    const query = new URLSearchParams({ [kind]: id })
    const response = await fetchImpl('https://slack.com/api/' + method + '?' + query, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.any([signal, deadlineSignal(2500)]),
      headers: { authorization: 'Bearer ' + botToken },
    })
    const body: unknown = response.ok ? await response.json() : undefined
    const result = response.ok ? envelope.parse(body) : undefined
    if (response.status === 429 || result?.error === 'ratelimited') {
      const seconds = Number(response.headers.get('retry-after')) || 60
      const until = Date.now() + Math.max(seconds, 1) * 1000
      paused.set(method, Math.max(until, paused.get(method) ?? 0))
      return
    }
    if (!result?.ok || signal.aborted) return
    if (kind === 'user') {
      const { user } = userInfo.parse(body)
      if (
        user.id !== id ||
        user.team_id !== teamId ||
        (user.profile?.team !== undefined && user.profile.team !== teamId)
      )
        return
      return label(user.profile?.display_name, user.profile?.real_name, user.real_name, user.name)
    }
    if (kind === 'bot') {
      const { bot } = botInfo.parse(body)
      if (bot.id !== id || (bot.team_id !== undefined && bot.team_id !== teamId)) return
      return label(bot.name)
    }
    const { channel } = channelInfo.parse(body)
    if (
      channel.id !== id ||
      (channel.team_id !== undefined && channel.team_id !== teamId) ||
      (channel.context_team_id !== undefined && channel.context_team_id !== teamId)
    )
      return
    return label(channel.name)
  }

  // Coalesce repeated mentions, cap backfill bursts and remember misses briefly.
  async function lookup(id: string, kind: Kind) {
    if (active === 4) await new Promise<void>((resume) => waiting.push(resume))
    else active++
    try {
      const value = await read(id, kind).catch(() => undefined)
      if (cache.size >= 256) cache.delete(cache.keys().next().value!)
      cache.set(id, { value, until: Date.now() + (value ? 3600000 : 30000) })
      return value
    } finally {
      pending.delete(id)
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }

  return async (id: string) => {
    if (signal.aborted) return
    const saved = cache.get(id)
    if (saved && saved.until > Date.now()) return saved.value
    if (saved) cache.delete(id)
    const current = pending.get(id)
    if (current) return current
    if (pending.size >= 32) return
    const channel = slackMention.shape.channelId.safeParse(id).success
    if (channel && !access.channels) return
    if (!channel && !(access.people && slackMention.shape.senderId.safeParse(id).success)) return
    const request = lookup(id, channel ? 'channel' : id.startsWith('B') ? 'bot' : 'user')
    pending.set(id, request)
    return request
  }
}
