import { z } from 'zod'
import { deliveryObservation, id } from '../contracts.ts'

const count = z.int().nonnegative()
const directSource = z.strictObject({ kind: z.literal('thread'), id, entry: id })
const destination = z.enum(['slack-thread', 'slack-dm', 'telegram-dm'])
const channel = z.string().min(1).max(101).optional()

// A generated answer, local completion or owner assessment cannot establish
// provider acceptance. Only the provider's receipt can count as sent.
export const deliveryCounts = z.strictObject({
  pending: count,
  sending: count,
  sent: count,
  failed: count,
  unknown: count,
  closed: count,
  untracked: count,
})
export type DeliveryCounts = z.infer<typeof deliveryCounts>
export const deliverySummary = deliveryCounts.extend({
  destination,
  channel,
  check: directSource.extend({ revision: z.int().positive().optional() }).optional(),
  assessment: z
    .strictObject({
      observation: deliveryObservation,
      at: z.int().nonnegative(),
      revision: z.int().positive(),
    })
    .optional(),
})
export type DeliverySummary = z.infer<typeof deliverySummary>

// A direct reply has one exact source, even when many replies share a chat.
// Native Slack requests stay grouped under their saved work reference.
export const replyPriority = ['unknown', 'failed', 'sending', 'pending', 'untracked'] as const
export const queuedReply = z.strictObject({
  status: z.enum(replyPriority),
  count: z.int().positive(),
  title: z.string().min(1).max(300),
  destination,
  channel,
  at: z.number(),
  revision: z.int().positive().optional(),
  intake: z.union([directSource, z.strictObject({ kind: z.literal('slack'), id })]),
})
