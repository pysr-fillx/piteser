import type { Document, MessageEntity, PhotoSize, Update } from '@grammyjs/types'
import {
  attachment,
  displayProfile,
  type Delivery,
  type Profile,
  type TextEntity,
} from '@piteser/core'
import { z } from 'zod'

export const telegramId = z.int().positive()
export const updates = z.array(
  z.looseObject({
    update_id: z
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - 1),
    message: z.unknown().optional(),
  }) satisfies z.ZodType<Pick<Update, 'update_id'>>,
)

// Validate the subset we consume. Some deliveries have no size or filename.
type Fields<T> = { [K in keyof T]?: z.ZodType<T[K]> }
const asset = {
  file_id: z.string().trim().min(1).max(512),
  file_size: z.int().nonnegative().optional(),
}
const document = z.object({
  ...asset,
  file_name: z.string().optional(),
  mime_type: z.string().optional(),
} satisfies Fields<Document>)
const photo = z.object({
  ...asset,
  width: z.int().positive().optional(),
  height: z.int().positive().optional(),
} satisfies Fields<Partial<PhotoSize>>)

export const names = {
  first_name: z.string().optional().catch(undefined),
  last_name: z.string().optional().catch(undefined),
  username: z.string().optional().catch(undefined),
}

const origin = z.object({
  chat: z.object({ id: z.int(), type: z.enum(['private', 'group', 'supergroup', 'channel']) }),
  from: z.object({ id: telegramId, is_bot: z.boolean(), ...names }).optional(),
  has_protected_content: z.boolean().optional(),
  has_media_spoiler: z.boolean().optional(),
  forward_origin: z.unknown().optional(),
  forward_from: z.unknown().optional(),
  forward_from_chat: z.unknown().optional(),
  forward_date: z.unknown().optional(),
  sender_chat: z.unknown().optional(),
  via_bot: z.unknown().optional(),
  business_connection_id: z.unknown().optional(),
})

const content = z.object({
  message_id: telegramId,
  message_thread_id: telegramId.optional(),
  date: z.int().nonnegative().max(999999999999).optional(),
  text: z.string().optional(),
  entities: z.unknown().optional(),
  caption: z.string().optional(),
  caption_entities: z.unknown().optional(),
  document: document.optional(),
  photo: z.array(photo).min(1).max(50).optional(),
})

const styles: Partial<Record<MessageEntity['type'], TextEntity['type']>> = {
  bold: 'bold',
  italic: 'italic',
  underline: 'underline',
  strikethrough: 'strike',
  code: 'code',
  pre: 'pre',
  spoiler: 'spoiler',
  blockquote: 'quote',
  expandable_blockquote: 'quote',
  mention: 'tag',
  text_mention: 'tag',
  hashtag: 'tag',
  cashtag: 'tag',
  bot_command: 'tag',
  text_link: 'link',
  url: 'link',
  email: 'link',
}
const range = z.object({
  type: z.string(),
  offset: z.int().nonnegative(),
  length: z.int().positive(),
  url: z.string().max(4096).optional(),
})

// Telegram counts UTF-16 code units, as String.slice does. Discard bad ranges
// individually so a new or malformed entity never costs us the message.
function formatting(text: string, input: unknown): TextEntity[] {
  if (!Array.isArray(input)) return []
  return input.slice(0, 256).flatMap<TextEntity>((item: unknown) => {
    const parsed = range.safeParse(item)
    if (!parsed.success) return []
    const { type, offset, length, url } = parsed.data
    if (!Object.hasOwn(styles, type) || offset + length > text.length) return []
    const style = styles[type as MessageEntity['type']]!
    const value = text.slice(offset, offset + length)
    if (!value.isWellFormed()) return []
    if (style !== 'link') return [{ type: style, offset, length }]
    const target = type === 'email' ? 'mailto:' + value : type === 'url' ? value : url
    if (!target || !/^(https?:\/\/|mailto:)/i.test(target) || !URL.canParse(target)) return []
    return [{ type: style, offset, length, url: target }]
  })
}

function media({ document, photo }: z.output<typeof content>) {
  if (document)
    return attachment(document.file_id, document.file_name, document.mime_type, document.file_size)
  // Prefer resolution. Older payloads can have only byte counts.
  const image = photo?.reduce((best, next) => {
    const pixels = (next.width ?? 0) * (next.height ?? 0)
    const previous = (best.width ?? 0) * (best.height ?? 0)
    if (pixels !== previous) return pixels > previous ? next : best
    return (next.file_size ?? -1) >= (best.file_size ?? -1) ? next : best
  })
  if (image) return attachment(image.file_id, 'photo.jpg', 'image/jpeg', image.file_size)
}

export function normalize(
  botId: number,
  owner: number,
  update: z.output<typeof updates>[number],
  botProfiles: readonly Profile[] = [],
): Delivery {
  if (update.message === undefined) return 'ignored'
  const route = origin.safeParse(update.message)
  if (!route.success) return 'invalid'
  const { chat, from, ...flags } = route.data
  if (
    chat.type !== 'private' ||
    chat.id !== owner ||
    flags.has_protected_content ||
    flags.has_media_spoiler ||
    flags.forward_origin !== undefined ||
    flags.forward_from !== undefined ||
    flags.forward_from_chat !== undefined ||
    flags.forward_date !== undefined ||
    flags.sender_chat !== undefined ||
    flags.via_bot !== undefined ||
    flags.business_connection_id !== undefined
  )
    return 'ignored'
  if (!from) return 'invalid'
  if (from.id !== owner || from.is_bot) return 'ignored'

  const parsed = content.safeParse(update.message)
  if (!parsed.success) return 'invalid'
  const { message_id, message_thread_id, date } = parsed.data
  const text = parsed.data.text ?? parsed.data.caption ?? ''
  const file = media(parsed.data)
  if (!text.trim() && !file) return 'ignored'
  const entities = formatting(
    text,
    parsed.data.text === undefined ? parsed.data.caption_entities : parsed.data.entities,
  )
  const profiles = [
    ...botProfiles,
    ...displayProfile(
      String(from.id),
      [from.first_name, from.last_name].filter(Boolean).join(' '),
      from.username,
    ),
  ]
  return {
    source: 'telegram',
    raw: update,
    accountId: String(botId),
    eventId: String(update.update_id),
    kind: 'dm',
    channelId: String(chat.id),
    threadId: String(message_thread_id ?? 'main'),
    messageId: String(message_id),
    senderId: String(from.id),
    senderKind: 'owner',
    occurredAt: date === undefined ? null : date * 1000,
    text,
    ...(profiles.length && { profiles }),
    ...(entities.length && { entities }),
    attachments: file ? [file] : [],
  }
}
