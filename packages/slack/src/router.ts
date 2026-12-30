import { z } from 'zod'
import type { AppMentionEvent, FileShareMessageEvent, GenericMessageEvent } from '@slack/types'
import { attachment, type Delivery } from '@piteser/core'
import type { SlackSettings } from './config.ts'

export type Identity = Pick<SlackSettings, 'teamId' | 'ownerId' | 'appId'> & {
  readonly botUserId: string
  readonly botId: string
  readonly appVerified: boolean
}

const id = z.string().min(1).max(128)
const userId = z.string().regex(/^[UW][A-Z0-9]+$/)
const botId = z.string().regex(/^B[A-Z0-9]+$/)
const appId = z.string().regex(/^A[A-Z0-9]+$/)
const stamp = z.string().regex(/^\d{1,12}\.\d{1,9}$/)
type SlackFile = NonNullable<FileShareMessageEvent['files']>[number]
type MessageFields = Pick<GenericMessageEvent | AppMentionEvent, 'type' | 'channel' | 'ts' | 'text'>
const hostedFile = z.object({
  id: z.string().regex(/^F[A-Z0-9]+$/),
  mode: z.literal('hosted'),
  is_external: z.literal(false).optional(),
  user: userId,
  name: z.string().nullish(),
  mimetype: z.string().optional(),
  size: z.int().nonnegative().optional(),
} satisfies { [K in keyof SlackFile]?: z.ZodType<SlackFile[K] | undefined> })

const callback = z.object({
  type: z.literal('event_callback'),
  event_id: id,
  team_id: id,
  api_app_id: appId,
  authorizations: z
    .array(
      z.object({
        is_bot: z.boolean(),
        user_id: userId.nullish(),
        team_id: id.nullish(),
      }),
    )
    .default([]),
  event: z.looseObject({
    type: z.string().min(1),
    subtype: z.string().optional(),
    hidden: z.boolean().optional(),
    edited: z.unknown().optional(),
    deleted_ts: z.unknown().optional(),
  }),
})
const message = z.object({
  type: z.enum(['message', 'app_mention']),
  channel: id,
  channel_type: z.string().optional(),
  ts: stamp,
  thread_ts: stamp.optional(),
  text: z.string().max(40000).default(''),
  subtype: z.enum(['bot_message', 'file_share']).optional(),
  user: userId.optional(),
  team: id.optional(),
  team_id: id.optional(),
  user_team: id.optional(),
  source_team: id.optional(),
  user_profile: z.object({ team: id.optional() }).optional(),
  bot_id: botId.optional(),
  app_id: appId.optional(),
  bot_profile: z
    .object({
      id: botId,
      app_id: appId.optional(),
      team_id: id.optional(),
      deleted: z.literal(false).optional(),
    })
    .optional(),
  files: z.array(z.unknown()).max(100).optional(),
}) satisfies z.ZodType<MessageFields>

export function normalize(body: unknown, identity: Identity): Delivery {
  const parsed = callback.safeParse(body)
  if (!parsed.success) return 'invalid'
  const { teamId, appId, ownerId, botUserId } = identity
  const { team_id, api_app_id, event_id, authorizations, event: header } = parsed.data
  if (
    team_id !== teamId ||
    api_app_id !== appId ||
    (header.type !== 'message' && header.type !== 'app_mention') ||
    (header.subtype !== undefined &&
      header.subtype !== 'file_share' &&
      header.subtype !== 'bot_message') ||
    header.hidden ||
    header.edited !== undefined ||
    header.deleted_ts !== undefined
  )
    return 'ignored'
  const payload = message.safeParse(header)
  if (!payload.success) return 'invalid'
  const event = payload.data
  const profile = event.bot_profile
  const teams = [
    event.team,
    event.team_id,
    event.user_team,
    event.source_team,
    event.user_profile?.team,
    profile?.team_id,
    ...authorizations.map((a) => a.team_id),
  ]
  if (teams.some((team) => team && team !== teamId)) return 'ignored'
  const dm = event.type === 'message'
  const bots = authorizations.filter((a) => a.is_bot)
  if (bots.length) {
    if (bots.some((a) => a.user_id !== botUserId)) return 'ignored'
  } else if (!dm && authorizations.length) {
    // A mention may carry only a user installation. Also require our exact tag below.
    if (authorizations.some((a) => !a.user_id || a.team_id !== teamId)) return 'ignored'
  } else if (!identity.appVerified) return 'ignored'

  const bot = event.bot_id ?? profile?.id
  const senderId = bot ?? event.user
  const fromBot = Boolean(bot || event.app_id)
  if (!senderId) return 'invalid'
  if (
    event.user === botUserId ||
    bot === identity.botId ||
    event.app_id === appId ||
    profile?.app_id === appId ||
    (profile && profile.id !== bot) ||
    (event.app_id && profile?.app_id && event.app_id !== profile.app_id) ||
    (event.subtype === 'bot_message' && !fromBot) ||
    (fromBot && event.user === ownerId)
  )
    return 'ignored'

  if (dm) {
    if (
      event.channel_type !== 'im' ||
      !/^D[A-Z0-9]+$/.test(event.channel) ||
      fromBot ||
      event.user !== ownerId
    )
      return 'ignored'
  } else if (
    !/^[CG][A-Z0-9]+$/.test(event.channel) ||
    (event.channel_type !== undefined && !['channel', 'group'].includes(event.channel_type)) ||
    !event.text.includes('<@' + botUserId + '>')
  )
    return 'ignored'

  const attachments = (event.files ?? []).flatMap((file) => {
    const result = hostedFile.safeParse(file)
    if (!result.success || result.data.user !== event.user) return []
    const { id: ref, name, mimetype: type, size } = result.data
    return [attachment(ref, name, type, size)]
  })
  if (!event.text.trim() && !attachments.length) return 'ignored'
  const [seconds, fraction] = event.ts.split('.')
  return {
    source: 'slack',
    accountId: teamId + ':' + appId,
    eventId: event_id,
    kind: dm ? 'dm' : 'mention',
    channelId: event.channel,
    threadId: event.thread_ts ?? event.ts,
    messageId: event.ts,
    senderId,
    senderKind: fromBot ? 'bot' : senderId === ownerId ? 'owner' : 'human',
    occurredAt: Number(seconds) * 1000 + Number(fraction!.slice(0, 3).padEnd(3, '0')),
    text: event.text,
    attachments,
  }
}
