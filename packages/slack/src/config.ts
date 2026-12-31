import { z } from 'zod'
import { SetupError } from '@piteser/core/errors'

export { SetupError }

const account = z.object({
  SLACK_TEAM_ID: z
    .string()
    .trim()
    .regex(/^T[A-Z0-9]+$/),
  SLACK_OWNER_ID: z
    .string()
    .trim()
    .regex(/^[UW][A-Z0-9]+$/),
})
const settings = account
  .extend({
    SLACK_APP_ID: z
      .string()
      .trim()
      .regex(/^A[A-Z0-9]+$/),
    SLACK_BOT_TOKEN: z
      .string()
      .trim()
      .regex(/^xoxb-\S+$/),
    SLACK_APP_TOKEN: z
      .string()
      .trim()
      .regex(/^xapp-\S+$/),
  })
  .transform((env) => ({
    teamId: env.SLACK_TEAM_ID,
    ownerId: env.SLACK_OWNER_ID,
    appId: env.SLACK_APP_ID,
    botToken: env.SLACK_BOT_TOKEN,
    appToken: env.SLACK_APP_TOKEN,
  }))
  .readonly()

const personal = account.extend({
  SLACK_USER_TOKEN: z
    .string()
    .trim()
    .regex(/^xoxp-\S+$/),
})

// A personal grant is never part of the bot or its reply settings.
export function readSlackPersonalSettings(env: Readonly<Record<string, string | undefined>>) {
  const mode = env.PITESER_SLACK_PERSONAL?.trim() || 'off'
  if (mode === 'off') return
  if (mode !== 'on') throw new SetupError('Set PITESER_SLACK_PERSONAL to on or off.')
  if (env.PITESER_PAIRED_WEB !== 'on')
    throw new SetupError('Slack Personal requires the paired HTTPS workspace.')
  const result = personal.safeParse(env)
  if (!result.success) throw invalidSetting(result.error)
  return Object.freeze({
    teamId: result.data.SLACK_TEAM_ID,
    ownerId: result.data.SLACK_OWNER_ID,
    userToken: result.data.SLACK_USER_TOKEN,
  })
}

const agent = z
  .object({
    PITESER_SLACK_AGENT_URL: z.url().refine((value) => {
      const url = URL.parse(value)
      if (!url) return false
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      return (
        !url.username &&
        !url.password &&
        !url.hash &&
        !url.search &&
        (url.protocol === 'https:' || (local && url.protocol === 'http:'))
      )
    }),
    PITESER_SLACK_AGENT_MODEL: z.string().trim().min(1),
    PITESER_SLACK_AGENT_API_KEY: z.string().trim().default(''),
  })
  .transform((env) => ({
    url: env.PITESER_SLACK_AGENT_URL,
    model: env.PITESER_SLACK_AGENT_MODEL,
    key: env.PITESER_SLACK_AGENT_API_KEY,
  }))
  .readonly()

export type AgentSettings = z.output<typeof agent>
export type SlackSettings = z.output<typeof settings> & { readonly agent?: AgentSettings }

export function readSettings(env: Readonly<Record<string, string | undefined>>): SlackSettings {
  const slack = settings.safeParse(env)
  if (!slack.success) throw invalidSetting(slack.error)
  switch (env.PITESER_SLACK_REPLIES?.trim() || 'off') {
    case 'off':
      return slack.data
    case 'on': {
      const parsed = agent.safeParse(env)
      if (!parsed.success) throw invalidSetting(parsed.error)
      return Object.freeze({ ...slack.data, agent: parsed.data })
    }
    default:
      throw new SetupError('Set PITESER_SLACK_REPLIES to on or off.')
  }
}

function invalidSetting(error: z.ZodError) {
  // Zod diagnostics can contain input. Only show the key from the schema.
  const key = error.issues[0]?.path[0]
  return new SetupError(typeof key === 'string' ? `Check ${key} in .env.` : 'Check your .env.')
}
