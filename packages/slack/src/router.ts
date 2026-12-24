import { z } from 'zod'
import type { SlackSettings } from './config.ts'

type Identity = Pick<SlackSettings, 'teamId' | 'ownerId' | 'appId'> & {
  readonly botUserId: string
  readonly appVerified?: boolean
}

export type SlackMessage = Readonly<{
  id: string
  teamId: string
  appId: string
  userId: string
  kind: 'dm' | 'mention'
  channelId: string
  threadTs: string
  text: string
}>

export type MessageHandler = (message: SlackMessage) => string | null | Promise<string | null>

export type Reply = {
  channel: string
  thread_ts: string
  text: string
  mrkdwn: false
  unfurl_links: false
  unfurl_media: false
}

const id = z.string().min(1)
const callback = z.object({
  type: z.literal('event_callback'),
  event_id: id,
  team_id: id,
  api_app_id: id,
  authorizations: z
    .array(
      z.object({
        is_bot: z.boolean(),
        user_id: id.nullish(),
        team_id: id.nullish(),
      }),
    )
    .optional(),
  event: z.object({
    type: z.enum(['message', 'app_mention']),
    user: id,
    channel: id,
    channel_type: z.string().optional(),
    ts: id,
    thread_ts: id.optional(),
    text: z.string().trim().min(1),
    subtype: z.never().optional(),
    bot_id: z.never().optional(),
    bot_profile: z.never().optional(),
    hidden: z.literal(false).optional(),
  }),
})

// Only pass the normalized owner message to the handler, never the envelope or tokens.
export function normalize(body: unknown, identity: Identity): SlackMessage | undefined {
  const parsed = callback.safeParse(body)
  if (!parsed.success) return
  const { teamId, ownerId, appId, botUserId, appVerified } = identity
  const { event, event_id, team_id, api_app_id, authorizations = [] } = parsed.data
  if (
    !botUserId ||
    team_id !== teamId ||
    api_app_id !== appId ||
    event.user !== ownerId ||
    event.user === botUserId
  )
    return

  // auth.test may omit app_id. In that case require a matching bot authorization.
  const bots = authorizations.filter((a) => a.is_bot)
  const matches = bots.some((a) => a.user_id === botUserId && (!a.team_id || a.team_id === teamId))
  if (!matches && (!appVerified || bots.length > 0)) return

  let text = event.text
  const dm = event.type === 'message' && event.channel_type === 'im'
  const mention = '<@' + botUserId + '>'
  if (!dm) {
    if (event.type !== 'app_mention' || !text.startsWith(mention)) return
    text = text.slice(mention.length).trim()
  }
  if (!text) return
  return Object.freeze({
    id: event_id,
    teamId,
    appId,
    userId: event.user,
    kind: dm ? 'dm' : 'mention',
    channelId: event.channel,
    threadTs: event.thread_ts ?? event.ts,
    text,
  })
}

export function makeRouter(
  identity: Identity,
  handler: MessageHandler,
  send: (reply: Reply) => void | Promise<void>,
  report: (message: string) => void = console.error,
) {
  const active = new Set<string>()
  const recent = new Set<string>()
  return async (body: unknown): Promise<'ignored' | 'duplicate' | 'sent' | 'failed'> => {
    const message = normalize(body, identity)
    if (!message) return 'ignored'
    const { id, channelId, threadTs } = message
    if (active.has(id) || recent.has(id)) return 'duplicate'
    active.add(id)
    try {
      const text = await handler(message)
      if (text == null) return 'ignored'
      if (typeof text !== 'string' || !text.trim()) throw new Error('Expected non-empty text')
      await send({
        channel: channelId,
        thread_ts: threadTs,
        text,
        mrkdwn: false,
        unfurl_links: false,
        unfurl_media: false,
      })
      return 'sent'
    } catch {
      // An ambiguous timeout may mean Slack accepted the message.
      // Avoid reposting it automatically. A fresh command has a new event ID.
      report('Could not confirm a reply. Check Slack before sending a new command.')
      return 'failed'
    } finally {
      active.delete(id)
      recent.add(id)
      if (recent.size > 1000) {
        const oldest = recent.values().next()
        if (!oldest.done) recent.delete(oldest.value)
      }
    }
  }
}
