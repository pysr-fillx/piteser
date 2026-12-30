import { z } from 'zod'
import { directTarget, id } from '../contracts.ts'
import { inboxLane, inboxTarget, type BriefItem, type InboxRecord } from '../inbox.ts'

export const deliveryReview = directTarget.extend({
  kind: z.literal('delivery'),
  revision: z.int().positive(),
})
export type DeliveryReview = z.infer<typeof deliveryReview>

// A pointer can only select an existing panel. Versions prevent an old link
// from silently opening a replacement report, approval or Slack decision.
// Never serialize a command, a proposed reply or source text in navigation.
export const reviewTarget = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.enum(['mention', 'approval', 'task']),
    id,
    createdAt: z.number(),
    expected: z.string().min(1).max(1024),
  }),
  z.strictObject({ kind: z.literal('question'), id, version: id }),
  z.strictObject({ kind: z.literal('draft'), id, thread: id, entry: id }),
  z.strictObject({ kind: z.literal('discussion'), id, run: id }),
])
export type ReviewTarget = z.infer<typeof reviewTarget>

export function reviewInbox(item: BriefItem, record?: InboxRecord): ReviewTarget | undefined {
  if (inboxLane(item, record) !== 'decisions') return
  return { ...inboxTarget(item, record), createdAt: item.value.createdAt }
}

const destination = z.union([reviewTarget, deliveryReview])
export function reviewHref(target: ReviewTarget | DeliveryReview) {
  return '/#review/' + encodeURIComponent(JSON.stringify(destination.parse(target)))
}

export function parseReview(hash: string) {
  if (!hash.startsWith('review/') || hash.length > 5000) return
  try {
    return destination.safeParse(JSON.parse(decodeURIComponent(hash.slice(7)))).data
  } catch {
    return
  }
}
