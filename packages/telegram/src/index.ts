import timers from 'node:timers/promises'
import { z } from 'zod'
import { SetupError, type Append, type Channel, type InboundEvent } from '@piteser/core'
import { deadlineSignal } from '@piteser/core/deadlines'

const botToken = z
  .string()
  .trim()
  .regex(/^[1-9]\d*:[a-zA-Z0-9_-]+$/)
const telegramId = z.int().positive()
const ownerId = z
  .string()
  .trim()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(telegramId)
export type TelegramSettings = Readonly<{ botToken: string; ownerId: number }>

export function readTelegramSettings(env: NodeJS.ProcessEnv): TelegramSettings | undefined {
  if (!env.TELEGRAM_BOT_TOKEN?.trim() && !env.TELEGRAM_OWNER_ID?.trim()) return
  const token = botToken.safeParse(env.TELEGRAM_BOT_TOKEN)
  if (!token.success) throw new SetupError('Check TELEGRAM_BOT_TOKEN in .env.')
  const owner = ownerId.safeParse(env.TELEGRAM_OWNER_ID)
  if (!owner.success) throw new SetupError('Check TELEGRAM_OWNER_ID in .env.')
  return Object.freeze({ botToken: token.data, ownerId: owner.data })
}

const identity = z.object({ id: telegramId, is_bot: z.literal(true) })
const asset = z.object({ file_id: z.string().min(1).max(512), file_size: z.int().positive() })
const updates = z.array(
  z.object({ update_id: z.int().nonnegative(), message: z.unknown().optional() }),
)
const direct = z.object({
  chat: z.object({ id: telegramId, type: z.literal('private') }),
  from: z.object({ id: telegramId, is_bot: z.literal(false) }),
  message_id: telegramId,
  message_thread_id: telegramId.optional(),
  date: z.int().nonnegative().max(999999999999).optional(),
  text: z.string().optional(),
  caption: z.string().optional(),
  document: asset.extend({ file_name: z.string(), mime_type: z.string().default('') }).optional(),
  photo: z.array(asset).min(1).max(50).optional(),
  has_protected_content: z.literal(false).optional(),
  has_media_spoiler: z.literal(false).optional(),
  forward_origin: z.never().optional(),
  forward_from: z.never().optional(),
  forward_from_chat: z.never().optional(),
  forward_date: z.never().optional(),
  sender_chat: z.never().optional(),
  via_bot: z.never().optional(),
  business_connection_id: z.never().optional(),
})

function normalize(
  botId: number,
  owner: number,
  update: z.output<typeof updates>[number],
): InboundEvent | undefined {
  const parsed = direct.safeParse(update.message)
  if (!parsed.success) return
  const { chat, from, message_id, message_thread_id, date, document, photo } = parsed.data
  if (chat.id !== owner || from.id !== owner) return
  const text = parsed.data.text ?? parsed.data.caption ?? ''
  const image = photo?.toSorted((a, b) => b.file_size - a.file_size)[0]
  const file = document
    ? {
        ref: document.file_id,
        name: document.file_name,
        type: document.mime_type,
        size: document.file_size,
      }
    : image
      ? {
          ref: image.file_id,
          name: 'photo.jpg',
          type: 'image/jpeg',
          size: image.file_size,
        }
      : undefined
  if (!text.trim() && !file) return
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

const result = z.object({ ok: z.literal(true), result: z.unknown() })
const rateLimit = z.object({ parameters: z.object({ retry_after: z.int().positive() }) })
type Options = { fetchImpl?: typeof fetch; report?: (message: string) => void }

function client(settings: TelegramSettings, fetchImpl: typeof fetch, signal: AbortSignal) {
  let resumeAt = 0
  async function call(method: 'getMe' | 'getUpdates', body: object) {
    const pause = resumeAt - Date.now()
    if (pause > 0) await timers.setTimeout(pause, undefined, { signal })
    const response = await fetchImpl(
      'https://api.telegram.org/bot' + settings.botToken + '/' + method,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.any([signal, deadlineSignal(method === 'getUpdates' ? 35000 : 12000)]),
      },
    )
    if (response.status === 429) {
      const failure = rateLimit.safeParse(await response.json())
      const seconds = failure.success ? failure.data.parameters.retry_after : 30
      resumeAt = Date.now() + Math.min(seconds, 86400) * 1000
    }
    if (!response.ok) throw new Error('Telegram request failed.')
    return result.parse(await response.json()).result
  }

  return {
    async verify() {
      try {
        const bot = identity.parse(await call('getMe', {}))
        if (bot.id === settings.ownerId) throw new Error('Expected a human owner.')
        return bot.id
      } catch {
        // Fetch errors may contain the token-bearing URL.
        throw new SetupError('Telegram getMe failed. Check the bot, owner and connection.')
      }
    },
    async poll(offset: number) {
      return updates.parse(
        await call('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] }),
      )
    },
  }
}

export function checkTelegram(settings: TelegramSettings) {
  return client(settings, globalThis.fetch, new AbortController().signal).verify()
}

export function createTelegramChannel(
  settings: TelegramSettings,
  append: Append,
  { fetchImpl = globalThis.fetch, report = console.error }: Options = {},
): Channel {
  const controller = new AbortController()
  const { signal } = controller
  const api = client(settings, fetchImpl, signal)
  let startup: Promise<void> | undefined
  let polling: Promise<void> | undefined

  async function poll(botId: number) {
    // Telegram retains unconfirmed updates. On restart read its pending queue
    // from the beginning and let SQLite deduplicate a replay after a crash.
    let offset = 0
    let retryMs = 1000
    while (!signal.aborted) {
      try {
        const batch = await api.poll(offset)
        for (const update of batch) {
          if (signal.aborted) return
          if (update.update_id < offset) continue
          const event = normalize(botId, settings.ownerId, update)
          if (event) append(event)
          // The next getUpdates confirms earlier deliveries. Never advance
          // beyond a failed write, even when a later message is in this batch.
          offset = update.update_id + 1
        }
        retryMs = 1000
      } catch {
        if (signal.aborted) return
        report('Telegram ingestion failed. Check the connection and event database. Retrying.')
        await timers.setTimeout(retryMs, undefined, { signal }).catch(() => {})
        retryMs = Math.min(30000, retryMs * 2)
      }
    }
  }

  async function start() {
    const id = await api.verify()
    if (!signal.aborted) polling = poll(id)
  }
  return {
    start: () => (startup ??= start()),
    async stop() {
      controller.abort()
      await startup?.catch(() => {})
      await polling
    },
  }
}
