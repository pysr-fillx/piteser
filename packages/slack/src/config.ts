import { z } from 'zod'
import { SetupError } from '@piteser/core/errors'

export { SetupError }

const settings = z
  .object({
    SLACK_TEAM_ID: z
      .string()
      .trim()
      .regex(/^T[A-Z0-9]+$/),
    SLACK_OWNER_ID: z
      .string()
      .trim()
      .regex(/^[UW][A-Z0-9]+$/),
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

export type SlackSettings = z.output<typeof settings>

export function readSettings(env: Readonly<Record<string, string | undefined>>): SlackSettings {
  const parsed = settings.safeParse(env)
  if (!parsed.success) {
    // Zod diagnostics can contain input. Only show the key from the schema.
    const key = parsed.error.issues[0]?.path[0]
    throw new SetupError(typeof key === 'string' ? `Check ${key} in .env.` : 'Check your .env.')
  }
  return parsed.data
}
