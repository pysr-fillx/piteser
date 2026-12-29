import { z } from 'zod'
import { bot, id, model, promptLimit } from './contracts.ts'
import { projectKey, projectVersion } from './projects.ts'

const prompt = z.string().trim().min(1).max(promptLimit)
const current = { id, revision: z.uuid() }
export const followUp = z.strictObject({
  ...current,
  ...model.shape,
  botId: id,
  botName: bot.shape.name,
  project: projectKey.optional(),
  projectVersion: projectVersion.optional(),
  after: id,
  prompt,
  held: z
    .enum([
      'stopped',
      'failed',
      'review',
      'restart',
      'permission',
      'project',
      'bot',
      'model',
      'busy',
    ])
    .optional(),
})
export type FollowUp = z.infer<typeof followUp>

// A queued message inherits the running turn's recipient and route on the
// server. The owner cannot attach a new file, connector or approval decision.
export const followUpCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('followUp.queue'), id, after: id, prompt }),
  z.strictObject({ type: z.literal('followUp.edit'), ...current, prompt }),
  z.strictObject({ type: z.literal('followUp.cancel'), ...current }),
  z.strictObject({
    type: z.literal('followUp.retry'),
    ...current,
    expectedBot: bot,
    projectVersion: projectVersion.optional(),
  }),
])
