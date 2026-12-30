import { deadlineSignal } from '@piteser/core/deadlines'
import { setTimeout as delay } from 'node:timers/promises'
import type { ReplyObserver } from '@piteser/agent'
import { SetupError } from '@piteser/core'
import { z } from 'zod'
import { replyText, type Channel, type ChannelHandler } from './handler.ts'
import type { ChannelFiles } from './files.ts'
import { telegramTransfer } from './transfers.ts'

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
  text: z.string().trim().min(1).optional(),
  entities: z.array(z.object({ type: z.string() })).optional(),
  quote: z.unknown().optional(),
  external_reply: z.unknown().optional(),
  document: asset.extend({ file_name: z.string(), mime_type: z.string().default('') }).optional(),
  photo: z.array(asset).min(1).max(50).optional(),
  has_protected_content: z.literal(false).optional(),
  has_media_spoiler: z.literal(false).optional(),
  // A forwarded message can contain another person's command.
  forward_origin: z.never().optional(),
  forward_from: z.never().optional(),
  forward_from_chat: z.never().optional(),
  forward_date: z.never().optional(),
  sender_chat: z.never().optional(),
  via_bot: z.never().optional(),
  business_connection_id: z.never().optional(),
})
const result = z.object({ ok: z.literal(true), result: z.unknown() })
const rejection = z.object({
  ok: z.literal(false),
  error_code: z
    .int()
    .gte(400)
    .lt(500)
    .refine((code) => code !== 408),
})
const rateLimit = z.object({ parameters: z.object({ retry_after: z.int().positive() }) })
const receipt = direct.pick({ chat: true, message_id: true, message_thread_id: true }).extend({
  reply_to_message: z.object({ message_id: telegramId }).optional(),
})
class TelegramRejected extends Error {}

type Options = {
  fetchImpl?: typeof fetch
  report?: (message: string) => void
  files?: ChannelFiles
}

export function createTelegramChannel(
  settings: TelegramSettings,
  handle: ChannelHandler,
  { fetchImpl = globalThis.fetch, report = console.error, files }: Options = {},
): Channel {
  const controller = new AbortController()
  const { signal } = controller
  let startup: Promise<void> | undefined
  let polling: Promise<void> | undefined
  let resumeAt = 0

  async function call(method: 'getMe' | 'getUpdates' | 'sendMessage', body: object) {
    const pause = resumeAt - Date.now()
    if (pause > 0) await delay(pause, undefined, { signal })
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
    if (response.status >= 400 && response.status < 500 && response.status !== 408)
      throw new TelegramRejected()
    if (!response.ok) throw new Error('Telegram request failed.')
    const payload: unknown = await response.json()
    if (rejection.safeParse(payload).success) throw new TelegramRejected()
    return result.parse(payload).result
  }

  async function receive(botId: number, id: number, message: unknown) {
    const parsed = direct.safeParse(message)
    if (!parsed.success) return
    const { chat, from, message_id, message_thread_id, text, document, photo } = parsed.data
    if (chat.id !== settings.ownerId || from.id !== settings.ownerId) return
    const conversation = [String(chat.id), String(message_thread_id ?? 'main')] as const
    const image = photo?.toSorted((a, b) => b.file_size - a.file_size)[0]
    const media = document
      ? {
          ref: document.file_id,
          name: document.file_name,
          type: document.mime_type,
          size: document.file_size,
        }
      : image
        ? { ref: image.file_id, name: 'photo.jpg', type: 'image/jpeg', size: image.file_size }
        : undefined
    if (!text && !media) return
    files?.observe('telegram', conversation, String(id), media ? [media] : [])
    if (media || !text) return
    // Telegram's plain text omits quote boundaries and spoiler formatting.
    const { quote, external_reply, entities } = parsed.data
    const sharedOrQuoted =
      quote !== undefined ||
      external_reply !== undefined ||
      entities?.some(
        ({ type }) =>
          type === 'blockquote' || type === 'expandable_blockquote' || type === 'spoiler',
      )
    let observe: ReplyObserver | undefined
    const reply = await handle(
      {
        source: 'telegram',
        account: [String(botId), String(from.id)],
        conversation,
        deliveryId: String(id),
        text,
        ...(sharedOrQuoted ? { allowLearning: false } : {}),
      },
      signal,
      (record) => {
        observe = record
      },
    )
    if (!reply || signal.aborted) return
    if (observe && !observe('sending')) return
    try {
      const sent = await call('sendMessage', {
        chat_id: chat.id,
        message_thread_id,
        reply_parameters: { message_id },
        link_preview_options: { is_disabled: true },
        text: replyText(reply),
      })
      if (observe) {
        const ack = receipt.safeParse(sent)
        if (
          !ack.success ||
          ack.data.chat.id !== chat.id ||
          ack.data.message_thread_id !== message_thread_id ||
          (ack.data.reply_to_message && ack.data.reply_to_message.message_id !== message_id)
        )
          throw new Error('Telegram did not confirm the destination.')
      }
    } catch (error) {
      observe?.(error instanceof TelegramRejected ? 'failed' : 'unknown')
      throw error
    }
    observe?.('sent')
  }

  async function poll(botId: number) {
    let offset = 0
    let retryMs = 1000
    while (!signal.aborted) {
      try {
        const batch = updates.parse(
          await call('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] }),
        )
        retryMs = 1000
        for (const update of batch) {
          if (signal.aborted) return
          if (update.update_id < offset) continue
          // Acknowledge ignored events too. Never retry an ambiguous send.
          offset = update.update_id + 1
          try {
            await receive(botId, update.update_id, update.message)
          } catch {
            if (!signal.aborted)
              report('Could not confirm a Telegram reply. Check the chat before retrying.')
          }
        }
      } catch {
        if (signal.aborted) return
        report('Telegram polling failed. Check the bot and connection. Retrying.')
        await delay(retryMs, undefined, { signal }).catch(() => {})
        retryMs = Math.min(30000, retryMs * 2)
      }
    }
  }

  async function start() {
    try {
      const bot = identity.parse(await call('getMe', {}))
      if (bot.id === settings.ownerId) throw new Error('Expected a human owner.')
      // Restore access to this installation's retained commands before
      // receiving any new updates, including after a quiet restart.
      if (!signal.aborted)
        handle.bindAccount?.('telegram', [String(bot.id), String(settings.ownerId)])
      if (!signal.aborted) files?.bind(telegramTransfer(settings, bot.id, signal, fetchImpl))
      if (!signal.aborted) polling = poll(bot.id)
    } catch {
      // Fetch errors may contain the token-bearing URL. Never pass them through.
      if (!signal.aborted)
        throw new SetupError('Telegram getMe failed. Check the bot, owner and connection.')
    }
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
