import { z } from 'zod'
import {
  slackMention,
  stripSlackStatusMarkup,
  stripSlackInventoryMarkup,
  type SlackMention,
} from '@piteser/core'
import type { SlackSettings } from './config.ts'

type Identity = Pick<SlackSettings, 'teamId' | 'ownerId' | 'appId'> & {
  readonly botUserId: string
  readonly botId?: string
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

type ReplyObserver = (status: 'sending' | 'sent' | 'failed' | 'unknown') => boolean
export type MessageHandler = (
  message: SlackMessage,
  capture?: (observe: ReplyObserver) => void,
) => string | null | Promise<string | null>
export type MentionHandler = (message: SlackMention) => Promise<void>

// Explicit rejection is different from losing the provider response.
export class SlackReplyRejected extends Error {}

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
const envelope = z.object({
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
})
const callback = envelope.extend({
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
    app_id: z.never().optional(),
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

function authorized(
  { team_id, api_app_id, authorizations = [] }: z.infer<typeof envelope>,
  { teamId, appId, botUserId, appVerified }: Identity,
  publicMention = false,
) {
  if (!botUserId || team_id !== teamId || api_app_id !== appId) return false
  const bots = authorizations.filter((a) => a.is_bot)
  if (bots.length)
    return bots.every((a) => a.user_id === botUserId && (!a.team_id || a.team_id === teamId))
  // Slack can include just a user installation on app_mention. Only accept
  // this on the public route, which also checks for the auth.test bot tag.
  if (publicMention && authorizations.length)
    return authorizations.every(
      (a) => a.team_id === teamId && /^[UW][A-Z0-9]+$/.test(a.user_id ?? ''),
    )
  return appVerified === true
}

// Only pass the normalized owner message to the handler, never the envelope or tokens.
export function normalize(body: unknown, identity: Identity): SlackMessage | undefined {
  const parsed = callback.safeParse(body)
  if (!parsed.success || !authorized(parsed.data, identity)) return
  const { teamId, ownerId, appId, botUserId } = identity
  const { event, event_id } = parsed.data
  if (event.user !== ownerId || event.user === botUserId) return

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

const botId = z.string().regex(/^B[A-Z0-9]+$/)
const appId = z.string().regex(/^A[A-Z0-9]+$/)
const channelFlags = {
  is_ext_shared_channel: z.boolean().optional(),
  is_shared_channel: z.boolean().optional(),
}
const mentionCallback = envelope.extend({
  ...channelFlags,
  event: z.object({
    type: z.literal('app_mention'),
    subtype: z.enum(['bot_message', 'file_share']).optional(),
    ...channelFlags,
    is_share: z.boolean().optional(),
    hidden: z.literal(false).optional(),
    edited: z.never().optional(),
    deleted_ts: z.never().optional(),
    team: id.optional(),
    team_id: id.optional(),
    user_team: id.optional(),
    source_team: id.optional(),
    user_profile: z
      .object({
        team: id.optional(),
        display_name: z.string().optional(),
        name: z.string().optional(),
      })
      .optional(),
    channel: slackMention.shape.channelId,
    channel_type: z.enum(['channel', 'group']).optional(),
    ts: slackMention.shape.messageTs,
    thread_ts: slackMention.shape.threadTs.optional(),
    text: slackMention.shape.text,
    user: z
      .string()
      .regex(/^[UW][A-Z0-9]+$/)
      .optional(),
    bot_id: botId.optional(),
    app_id: appId.optional(),
    bot_profile: z
      .object({
        id: botId,
        app_id: appId.optional(),
        team_id: id.optional(),
        name: z.string().optional(),
        deleted: z.literal(false).optional(),
      })
      .optional(),
    attachments: z.array(z.unknown()).optional(),
    files: z.array(z.unknown()).optional(),
    blocks: z.array(z.unknown()).optional(),
  }),
})

// A bot can set fallback text unrelated to the visible blocks. Require an
// exact reconstruction, including a genuine user element for our bot.
const visibleStyle = z
  .record(z.string(), z.boolean())
  .refine((style) =>
    Object.entries(style).every(
      ([key, on]) => !on || key === 'bold' || key === 'italic' || key === 'code',
    ),
  )
  .optional()
const visibleSection = z.strictObject({
  type: z.literal('rich_text_section'),
  elements: z.array(
    z.discriminatedUnion('type', [
      z.strictObject({
        type: z.literal('user'),
        user_id: z.string().regex(/^[UW][A-Z0-9]{1,63}$/),
        style: visibleStyle,
      }),
      z.strictObject({ type: z.literal('text'), text: z.string(), style: visibleStyle }),
      // No custom link labels. The private brief may include a visible PR
      // URL, but this route never follows it.
      z.strictObject({
        type: z.literal('link'),
        url: z.string().regex(/^https:\/\/[^<>|\s]+$/),
        style: visibleStyle,
      }),
    ]),
  ),
})
const visibleBlock = z.strictObject({
  type: z.literal('rich_text'),
  block_id: z.string().optional(),
  elements: z.tuple([visibleSection]),
})

function matchingRichText(blocks: unknown[], fallback: string, botUserId: string) {
  if (blocks.length !== 1) return
  const block = visibleBlock.safeParse(blocks[0])
  if (!block.success) return
  const parts = block.data.elements[0].elements
  if (parts.some((part) => part.style?.code)) return
  const users = parts.filter((part) => part.type === 'user')
  const installed = users.filter((part) => part.user_id === botUserId)
  if (installed.length !== 1 || Object.values(installed[0]?.style ?? {}).some(Boolean)) return
  const rendered = parts
    .map((part) => {
      if (part.type === 'user') return '<@' + part.user_id + '>'
      if (part.type === 'link') return '<' + part.url + '>'
      return part.text
    })
    .join('')
  if (rendered !== fallback) return
  // Preserve the stricter single-tag, unstyled rule for automatic replies.
  if (
    users.length > 1 ||
    parts.some(
      (part) => part.type === 'link' || (part.style && Object.values(part.style).some(Boolean)),
    )
  )
    return 'research'
  return 'plain'
}

const sections = z
  .array(
    z.strictObject({
      type: z.literal('section'),
      block_id: z.string().optional(),
      text: z.strictObject({
        type: z.literal('mrkdwn'),
        text: z.string().min(1).max(3000),
        verbatim: z.boolean().optional(),
      }),
    }),
  )
  .min(1)
  .max(50)

function folded(text: string) {
  return text.replace(/[ \t\r\n]+/gu, ' ').trim()
}

const visibleHttps = /<https:\/\/[^<>|\s]+>/gu

// In mrkdwn, a literal tag inside a link label or open emphasis is
// ambiguous. Complete headings and visible URLs before the tag are fine.
function unstyledPrefix(before: string) {
  if (before.lastIndexOf('<') > before.lastIndexOf('>')) return false
  const plain = before.replace(visibleHttps, ' ').replace(/\*[^*_\n]+\*|_[^*_\n]+_/gu, ' ')
  return !/[*_~\\]/u.test(plain)
}

// Some apps flatten section breaks in the notification fallback. Compare all
// the words but keep the visible lines, including which recipient owns a task.
function matchingSections(blocks: unknown[], fallback: string) {
  const parsed = sections.safeParse(blocks)
  if (!parsed.success) return
  const lines = parsed.data.map((block) => block.text.text)
  const visible = lines.join('\n')
  if (folded(visible) !== folded(fallback)) return
  for (const line of lines) {
    // Only literal user references and unlabelled HTTPS links can use angle
    // brackets. A labelled link or a strike can conceal the actual request.
    if (!line.trim() || /[\\~]/u.test(line)) return
    const content = line.replace(visibleHttps, ' ')
    if (/[<>]/u.test(content.replace(/<@[UW][A-Z0-9]{1,63}>/gu, ' '))) return
  }
  return visible
}

// Match visible Slack rich text, including literal formatting markers in the
// history fallback. Code is only eligible for the separate private classifier,
// never for automatic sending on the live app_mention route.
export function historyText(text: string, blocks?: unknown[]) {
  if (!blocks) return { text, verified: true }
  const section = matchingSections(blocks, text)
  if (section) return { text: section, verified: true }
  if (blocks.length !== 1) return
  const block = visibleBlock.safeParse(blocks[0])
  if (!block.success) return
  let rendered = ''
  let plain = ''
  for (const part of block.data.elements[0].elements) {
    if (part.type === 'text' && /<@[UW][A-Z0-9]+>/u.test(part.text)) return
    const value =
      part.type === 'user'
        ? '<@' + part.user_id + '>'
        : part.type === 'link'
          ? '<' + part.url + '>'
          : part.text
    const style = part.style
    const mark = (style?.bold ? '*' : '') + (style?.italic ? '_' : '') + (style?.code ? '`' : '')
    rendered += mark + value + mark.split('').reverse().join('')
    plain += value
  }
  // Slack may append a final newline to the fallback even when the rich
  // section has no trailing line break. Keep the original message intact.
  const fallback = text.trimEnd()
  if (rendered.trimEnd() === fallback || plain.trimEnd() === fallback)
    return { text, verified: true }
  // A real user element can be absent from an app's notification fallback.
  // Let the owner inspect the visible message but never classify it privately.
  return { text: rendered, verified: false }
}

export const historyMessage = mentionCallback.shape.event.extend({
  type: z.literal('message'),
  text: slackMention.shape.text.default(''),
  channel: slackMention.shape.channelId.optional(),
  is_share: z.literal(false).optional(),
  is_forwarded: z.literal(false).optional(),
  is_ext_shared_channel: z.literal(false).optional(),
  is_shared_channel: z.literal(false).optional(),
})

// Both delivery paths must enforce identical sender and workspace checks.
export function channelSender(
  event: Omit<z.output<typeof mentionCallback.shape.event>, 'type' | 'channel'>,
  identity: Identity,
  authorizations: NonNullable<z.output<typeof envelope>['authorizations']> = [],
) {
  const { teamId, appId, botUserId, ownerId } = identity
  const profile = event.bot_profile
  const bot = event.bot_id ?? profile?.id
  const fromBot = Boolean(bot || event.app_id)
  const teams = [
    event.team,
    event.team_id,
    event.user_team,
    event.source_team,
    event.user_profile?.team,
    profile?.team_id,
    ...authorizations.map((authorization) => authorization.team_id),
  ]
  if (
    event.user === botUserId ||
    (bot && bot === identity.botId) ||
    event.app_id === appId ||
    profile?.app_id === appId ||
    (profile && profile.id !== bot) ||
    (event.app_id && profile?.app_id && event.app_id !== profile.app_id) ||
    teams.some((team) => team && team !== teamId) ||
    (event.subtype === 'bot_message' && !fromBot) ||
    (fromBot && event.user === ownerId)
  )
    return

  const name = fromBot
    ? profile?.name
    : event.user_profile?.display_name || event.user_profile?.name
  const senderLabel = name?.trim().replace(/\s+/g, ' ').slice(0, 100)
  const sender = fromBot ? 'bot' : event.user === ownerId ? 'owner' : 'human'
  return { senderId: bot ?? event.user, sender, ...(senderLabel ? { senderLabel } : {}) } as const
}

export function normalizeMention(body: unknown, identity: Identity): SlackMention | undefined {
  const parsed = mentionCallback.safeParse(body)
  if (!parsed.success || !authorized(parsed.data, identity, true)) return
  const { event, event_id } = parsed.data
  const { teamId, appId, botUserId } = identity
  const sender = channelSender(event, identity, parsed.data.authorizations)
  if (!sender) return

  const tag = '<@' + botUserId + '>'
  const sectionsText = event.blocks && matchingSections(event.blocks, event.text)
  const source = sectionsText ?? event.text
  const at = source.indexOf(tag)
  if (at === -1) return
  const before = source.slice(0, at)
  const after = source.slice(at + tag.length)
  const lineBreak = sectionsText && (/\n\s*$/u.test(before) || /^\s*\n/u.test(after))
  const text = [before.trim(), after.trim()]
    .filter(Boolean)
    .join(lineBreak ? '\n' : ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
  const inline =
    source.includes('`') &&
    !stripSlackInventoryMarkup(source).includes('`') &&
    stripSlackStatusMarkup(source).includes('`')
  const verifiedInline =
    inline &&
    (!event.blocks ||
      sectionsText ||
      (historyText(source, event.blocks)?.verified &&
        visibleBlock
          .safeParse(event.blocks[0])
          .data?.elements[0].elements.some(
            (part) =>
              part.type === 'user' &&
              part.user_id === botUserId &&
              !Object.values(part.style ?? {}).some(Boolean),
          )))
  const format =
    sectionsText || verifiedInline
      ? 'research'
      : event.blocks
        ? matchingRichText(event.blocks, event.text, botUserId)
        : 'plain'
  const restricted =
    parsed.data.is_ext_shared_channel ||
    parsed.data.is_shared_channel ||
    event.is_ext_shared_channel ||
    event.is_shared_channel ||
    event.is_share ||
    event.attachments?.length ||
    event.files?.length ||
    event.subtype === 'file_share' ||
    source.lastIndexOf(tag) !== at ||
    /\p{Cf}|&lt;@/u.test(source) ||
    ((!event.blocks || sectionsText) && !unstyledPrefix(before)) ||
    /^\s*>/m.test(text) ||
    (!verifiedInline && (sectionsText ? stripSlackStatusMarkup(sectionsText) : text).includes('`'))
  const normalized = slackMention.safeParse({
    eventId: event_id,
    originalText: event.text,
    teamId,
    appId,
    channelId: event.channel,
    threadTs: event.thread_ts ?? event.ts,
    messageTs: event.ts,
    ...sender,
    text,
    ...(restricted || format !== 'plain' ? { reviewOnly: true } : {}),
    ...(!restricted && format === 'research' ? { researchOnly: true } : {}),
  })
  if (normalized.success) return Object.freeze(normalized.data)
}

function incoming(body: unknown, identity: Identity, withMentions: boolean) {
  const owner = normalize(body, identity)
  if (owner?.kind === 'dm') return owner
  if (!owner && !withMentions) return
  const mention = normalizeMention(body, identity)
  if (
    owner &&
    mention?.sender === 'owner' &&
    !mention.reviewOnly &&
    /^(ping|help)$/i.test(owner.text)
  )
    return owner
  if (withMentions) return mention
}

export function makeRouter(
  identity: Identity,
  handler: MessageHandler,
  send: (reply: Reply, tracked: boolean) => void | Promise<void>,
  report: (message: string) => void = console.error,
  onMention?: MentionHandler,
) {
  const active = new Set<string>()
  const recent = new Set<string>()
  return async (
    body: unknown,
  ): Promise<'ignored' | 'duplicate' | 'sent' | 'received' | 'failed'> => {
    const message = incoming(body, identity, !!onMention)
    if (!message) return 'ignored'
    const id = 'eventId' in message ? message.eventId : message.id
    if (active.has(id) || recent.has(id)) return 'duplicate'
    active.add(id)
    try {
      if ('eventId' in message) {
        await onMention?.(message)
        return 'received'
      }
      let observe: ReplyObserver | undefined
      const text = await handler(message, (record) => {
        observe = record
      })
      if (text == null) return 'ignored'
      if (typeof text !== 'string' || !text.trim()) throw new Error('Expected non-empty text')
      if (observe && !observe('sending')) return 'ignored'
      try {
        await send(
          {
            channel: message.channelId,
            thread_ts: message.threadTs,
            text,
            mrkdwn: false,
            unfurl_links: false,
            unfurl_media: false,
          },
          !!observe,
        )
      } catch (error) {
        observe?.(error instanceof SlackReplyRejected ? 'failed' : 'unknown')
        throw error
      }
      observe?.('sent')
      return 'sent'
    } catch {
      // An ambiguous timeout may mean Slack accepted the message.
      // Avoid reposting it automatically. A fresh command has a new event ID.
      report(
        'eventId' in message
          ? 'Could not process a Slack mention.'
          : 'Could not confirm a reply. Check Slack before sending a new command.',
      )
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
