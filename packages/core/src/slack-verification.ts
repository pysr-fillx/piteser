import { z } from 'zod'

// Only a host-approved destination, sender and report may be checked. This is
// deliberately absent from the command schemas used by the browser and bots.
export const slackVerificationTarget = z.strictObject({
  channelId: z.string().regex(/^[CG][A-Z0-9]{1,63}$/),
  channel: z.string().regex(/^[a-z0-9_-]{1,80}$/),
  botId: z.string().regex(/^B[A-Z0-9]{1,63}$/),
  title: z
    .string()
    .trim()
    .min(3)
    .max(100)
    .regex(/^[^\r\n]+$/),
  date: z.iso.date(),
  offsetMinutes: z.int().min(-720).max(840),
  period: z.literal('previous_week').optional(),
})
export type SlackVerificationTarget = z.infer<typeof slackVerificationTarget>

// Use the service's local calendar day, including across New Year.
export function slackReportPeriod({ date, period }: SlackVerificationTarget) {
  if (period !== 'previous_week') return
  const day = new Date(date)
  const sunday = day.getUTCDay() || 7
  const before = (n: number) => new Date(day.valueOf() - n * 86400000).toISOString().slice(0, 10)
  return 'Mon ' + before(sunday + 6) + ' to Sun ' + before(sunday)
}

// Never use a model-supplied Markdown link as a receipt. Bind the permalink
// to the exact Slack channel and message in the approved calendar day.
export const slackVerification = z.discriminatedUnion('status', [
  slackVerificationTarget
    .extend({
      status: z.literal('verified'),
      messageTs: z.string().regex(/^\d{10}\.\d{6}$/),
      permalink: z
        .string()
        .max(256)
        .regex(/^https:\/\/[a-z0-9-]+\.slack\.com\/archives\/[CG][A-Z0-9]+\/p\d+$/),
    })
    .refine(({ channelId, messageTs, permalink, date, offsetMinutes }) => {
      const seconds = Number(messageTs.split('.')[0]) + offsetMinutes * 60
      return (
        Number.isFinite(seconds) &&
        new Date(seconds * 1000).toISOString().slice(0, 10) === date &&
        permalink.endsWith('/archives/' + channelId + '/p' + messageTs.replace('.', ''))
      )
    }),
  slackVerificationTarget.extend({
    status: z.enum(['not_found', 'ambiguous', 'no_access', 'incomplete', 'unavailable']),
  }),
])
export type SlackVerification = z.infer<typeof slackVerification>
export type SlackVerifier<Signal> = (
  target: SlackVerificationTarget,
  signal: Signal,
) => Promise<SlackVerification>
