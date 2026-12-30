import type { Document, PhotoSize, Update } from '@grammyjs/types'
import { attachment, type Delivery } from '@piteser/core'
import { z } from 'zod'

export const telegramId = z.int().positive()
export const updates = z.array(
  z.object({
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

const origin = z.object({
  chat: z.object({ id: z.int(), type: z.enum(['private', 'group', 'supergroup', 'channel']) }),
  from: z.object({ id: telegramId, is_bot: z.boolean() }).optional(),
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
  caption: z.string().optional(),
  document: document.optional(),
  photo: z.array(photo).min(1).max(50).optional(),
})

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
  return {
    source: 'telegram',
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
    attachments: file ? [file] : [],
  }
}
