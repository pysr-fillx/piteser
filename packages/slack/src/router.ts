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
  allowLearning?: false
  files?: Array<{ ref: string; name: string; type: string; size: number }>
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
// An ordinary web link can also have a preview. Only flag a shared message.
const messageShare = z
  .object({
    is_share: z.boolean().optional(),
    is_msg_unfurl: z.boolean().optional(),
    is_reply_unfurl: z.boolean().optional(),
    is_thread_root_unfurl: z.boolean().optional(),
  })
  .transform((flags) => Object.values(flags).some(Boolean))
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
    text: z.string().trim().optional(),
    attachments: z.array(messageShare).optional(),
    blocks: z
      .array(
        z.object({
          elements: z.array(z.object({ type: z.string() })).optional(),
        }),
      )
      .optional(),
    subtype: z.literal('file_share').optional(),
    files: z.array(z.unknown()).max(100).optional(),
    bot_id: z.never().optional(),
    bot_profile: z.never().optional(),
    hidden: z.literal(false).optional(),
  }),
})

const hostedFile = z.object({
  id: z.string().regex(/^F[A-Z0-9]+$/),
  mode: z.literal('hosted'),
  is_external: z.literal(false).optional(),
  user: id,
  name: id,
  mimetype: z.string(),
  size: z.int().positive(),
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

  let text = event.text ?? ''
  const dm = event.type === 'message' && event.channel_type === 'im'
  if (dm && !/^D[A-Z0-9]+$/.test(event.channel)) return
  const hasFiles = Boolean(event.files?.length) || event.subtype === 'file_share'
  if (hasFiles && (!dm || !event.files?.length)) return
  const files = event.files?.flatMap((item) => {
    const decoded = hostedFile.safeParse(item)
    if (!decoded.success || decoded.data.user !== ownerId) return []
    const { id: ref, name, mimetype: type, size } = decoded.data
    return [{ ref, name, type, size }]
  })
  // Captions never become agent prompts or commands, even when the provider
  // omitted a file or shared a format that this client cannot handle.
  if (hasFiles) text = ''
  const mention = '<@' + botUserId + '>'
  if (!dm) {
    if (event.type !== 'app_mention' || !text.startsWith(mention)) return
    text = text.slice(mention.length).trim()
  }
  if (!text && !files?.length) return
  // Slack flattens rich text into a fallback string. Keep the chat usable,
  // but do not treat a share or quoted passage as the owner's own words.
  const sharedOrQuoted =
    event.attachments?.some(Boolean) ||
    event.blocks?.some((block) =>
      block.elements?.some(
        ({ type }) => type === 'rich_text_quote' || type === 'rich_text_preformatted',
      ),
    )
  return Object.freeze({
    id: event_id,
    teamId,
    appId,
    userId: event.user,
    kind: dm ? 'dm' : 'mention',
    channelId: event.channel,
    threadTs: event.thread_ts ?? event.ts,
    text,
    ...(sharedOrQuoted ? { allowLearning: false as const } : {}),
    ...(files?.length ? { files } : {}),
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
