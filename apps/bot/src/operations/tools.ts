import { z } from 'zod'
import { checkInstallation, readSettings } from '@piteser/slack/installation'
import { checkFailure, lookupProbes, type ToolProbes } from '@piteser/agent/operations/tools'
import { readTelegramSettings } from '../channels/telegram.ts'

const botResponse = z.object({
  ok: z.literal(true),
  result: z.object({ is_bot: z.literal(true), id: z.int().positive() }),
})

// Installation and model credentials stay behind their existing adapters.
// No polling, message send, model generation or user-selected URL is possible.
export function createToolProbes(
  env: NodeJS.ProcessEnv,
  checkCatalog?: (signal: AbortSignal) => Promise<number>,
  transport: typeof fetch = fetch,
): ToolProbes {
  const probes = lookupProbes(env, transport)
  if (checkCatalog) {
    probes.codeo = {
      method: 'codeo-catalog',
      async run(signal) {
        const status = await checkCatalog(signal)
        return status === 200 ? 'verified' : checkFailure(status)
      },
    }
  }
  if (env.SLACK_BOT_TOKEN?.trim()) {
    probes.slack = {
      method: 'slack-installation',
      async run(signal) {
        let status = 0
        try {
          const result = await checkInstallation(readSettings(env), async (url, init) => {
            const response = await transport(url, {
              ...init,
              redirect: 'error',
              signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
            })
            status = response.status
            return response
          })
          return result.appVerified && result.scopesVerified ? 'verified' : 'partial'
        } catch {
          return checkFailure(status)
        }
      },
    }
  }
  if (env.TELEGRAM_BOT_TOKEN?.trim()) {
    probes.telegram = {
      method: 'telegram-identity',
      async run(signal) {
        const settings = readTelegramSettings(env)
        if (!settings) return 'failed'
        const response = await transport(
          'https://api.telegram.org/bot' + settings.botToken + '/getMe',
          {
            method: 'POST',
            redirect: 'error',
            signal,
          },
        )
        if (!response.ok) return checkFailure(response.status)
        const reply = botResponse.safeParse(await response.json())
        return reply.success &&
          reply.data.result.id !== settings.ownerId &&
          String(reply.data.result.id) === settings.botToken.split(':')[0]
          ? 'verified'
          : 'failed'
      },
    }
  }
  return probes
}
