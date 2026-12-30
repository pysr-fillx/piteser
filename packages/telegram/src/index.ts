import timers from 'node:timers/promises'
import { z } from 'zod'
import type { Opts } from '@grammyjs/types'
import { displayProfile, SetupError, type Connector, type Ingest } from '@piteser/core'
import { deadlineSignal } from '@piteser/core/deadlines'
import { names, normalize, telegramId, updates } from './router.ts'

export { normalize } from './router.ts'

const botToken = z
  .string()
  .trim()
  .regex(/^[1-9]\d*:[a-zA-Z0-9_-]+$/)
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

const identity = z.object({ id: telegramId, is_bot: z.literal(true), ...names })
const result = z.object({ ok: z.literal(true), result: z.unknown() })
const rateLimit = z.object({ parameters: z.object({ retry_after: z.int().positive() }) })
type Options = { fetchImpl?: typeof fetch; report?: (message: string) => void }

function client(settings: TelegramSettings, fetchImpl: typeof fetch, signal: AbortSignal) {
  let resumeAt = 0
  async function call<M extends 'getMe' | 'getUpdates'>(method: M, body: Opts<never>[M]) {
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
        return bot
      } catch {
        // Fetch errors may contain the token-bearing URL.
        throw new SetupError('Telegram getMe failed. Check the bot, owner and connection.')
      }
    },
    async poll(offset: number) {
      return call('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] })
    },
  }
}

export async function checkTelegram(settings: TelegramSettings) {
  return (await client(settings, globalThis.fetch, new AbortController().signal).verify()).id
}

export function createTelegramConnector(
  settings: TelegramSettings,
  { fetchImpl = globalThis.fetch, report = console.error }: Options = {},
) {
  const controller = new AbortController()
  const { signal } = controller
  const api = client(settings, fetchImpl, signal)
  let startup: Promise<void> | undefined
  let polling: Promise<void> | undefined

  async function poll(bot: z.output<typeof identity>, ingest: Ingest) {
    const botProfiles = displayProfile(String(bot.id), bot.first_name, bot.username)
    // Telegram retains unconfirmed updates. On restart read its pending queue
    // from the beginning and let SQLite deduplicate a replay after a crash.
    let offset = 0
    let retryMs = 1000
    while (!signal.aborted) {
      try {
        const batch = updates.safeParse(await api.poll(offset))
        if (signal.aborted) return
        if (!batch.success) {
          // Without reliable IDs we cannot safely confirm any part of this batch.
          ingest('invalid')
          throw new Error('Invalid Telegram update IDs.')
        }
        for (const update of batch.data.sort((a, b) => a.update_id - b.update_id)) {
          if (signal.aborted) return
          ingest(normalize(bot.id, settings.ownerId, update, botProfiles))
          // The next getUpdates confirms earlier deliveries. Never advance
          // beyond a failed write, even when a later message is in this batch.
          offset = Math.max(offset, update.update_id + 1)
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

  async function start(ingest: Ingest) {
    const bot = await api.verify()
    if (!signal.aborted) polling = poll(bot, ingest)
  }
  return {
    source: 'telegram',
    start: (ingest) => (startup ??= start(ingest)),
    async stop() {
      controller.abort()
      await startup?.catch(() => {})
      await polling
    },
  } satisfies Connector
}
