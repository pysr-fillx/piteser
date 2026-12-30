import { z } from 'zod'
import { deliveryCounts, deliverySummary, queuedReply } from './delivery.ts'
import { recentEvents } from './events.ts'
import { reviewTarget } from './review.ts'
import type { BriefItem } from '../inbox.ts'
import { id } from '../contracts.ts'
import { projectKey } from '../projects.ts'

// Kinds share an ID namespace only within their own domain. Keep this pair
// intact in URLs, filters and links to a source or execution trace.
export const workRef = z.strictObject({
  kind: z.enum(['task', 'discussion', 'thread', 'slack', 'question', 'announcement']),
  id,
})
export const workStatus = z.enum([
  'ready',
  'active',
  'blocked',
  'review',
  'failed',
  'completed',
  'cancelled',
])
export const workSource = z.enum([
  'web',
  'slack',
  'telegram',
  'board',
  'task',
  'schedule',
  'workflow',
  'release',
])
const person = z.strictObject({ id, name: z.string().min(1).max(32) })
const workAgent = person.extend({
  role: z.enum(['coordinator', 'specialist', 'assignee', 'responder']),
})

export { deliverySummary, type DeliverySummary } from './delivery.ts'

export const intakeRef = z.union([
  z.strictObject({ kind: z.enum(['slack', 'thread', 'schedule']), id, entry: id.optional() }),
  z.strictObject({ kind: z.literal('command'), id, entry: id }),
])

export const workItem = workRef.extend({
  aliases: z.array(workRef),
  title: z.string().min(1).max(300),
  status: workStatus,
  detail: z.string().max(300),
  source: workSource,
  project: projectKey.optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  agents: z.array(workAgent),
  review: reviewTarget.optional(),
  delivery: deliverySummary.optional(),
  events: recentEvents.optional(),
  related: z
    .array(
      workRef.extend({
        relation: z.enum(['trigger', 'followup']),
        title: z.string().max(300),
        status: workStatus,
        source: workSource,
      }),
    )
    .optional(),
  intake: intakeRef.optional(),
  automation: z.strictObject({ kind: z.enum(['workflow', 'schedule', 'release']), id }).optional(),
  prerequisites: z
    .array(
      z.strictObject({
        id: id.optional(),
        title: z.string().max(300),
        done: z.boolean(),
      }),
    )
    .max(32),
  facts: z.array(z.strictObject({ name: z.string().max(80), value: z.string().max(300) })),
})

export const workPageSize = 60
export const replyPageSize = 6
const replyPage = z.strictObject({
  counts: deliveryCounts,
  offset: z.int().nonnegative(),
  total: z.int().nonnegative(),
  rows: z.array(queuedReply.extend({ work: workRef })).max(replyPageSize),
})
export type ReplyPage = z.infer<typeof replyPage>
export const workQuery = z.strictObject({
  lookup: workRef.optional(),
  timeline: z.boolean().optional(),
  search: z.string().trim().max(160).optional(),
  agent: id.optional(),
  source: workSource.optional(),
  status: workStatus.optional(),
  offset: z.int().nonnegative().optional(),
  replyOffset: z.int().nonnegative().optional(),
})
export const workResult = z.strictObject({
  revision: z.int().nonnegative(),
  total: z.int().nonnegative(),
  matching: z.int().nonnegative(),
  items: z.array(workItem).max(workPageSize),
  replies: replyPage.optional(),
  people: z.array(person),
})

export type WorkRef = z.infer<typeof workRef>
export type WorkAgent = z.infer<typeof workAgent>
export type WorkItem = z.infer<typeof workItem>
export type WorkSource = z.infer<typeof workSource>
export type WorkStatus = z.infer<typeof workStatus>
export type WorkQuery = z.infer<typeof workQuery>
export type WorkResult = z.infer<typeof workResult>

export function matchesWork(item: WorkItem, ref: WorkRef) {
  const matches = (other: WorkRef) => other.kind === ref.kind && other.id === ref.id
  return matches(item) || item.aliases.some(matches)
}

// Resolve the actual source, including a Slack follow-up or the conversation
// that proposed a command. A standalone approval has no owning work item.
export function decisionWork(item: BriefItem): WorkRef | undefined {
  if (item.kind === 'mention') return { kind: 'slack', id: item.value.id }
  if (item.kind === 'task') return { kind: 'task', id: item.value.id }
  if (item.value.threadId) return { kind: 'thread', id: item.value.threadId }
}

const lanes = {
  ready: 'ready',
  active: 'active',
  blocked: 'attention',
  failed: 'attention',
  review: 'attention',
  completed: 'closed',
  cancelled: 'closed',
} as const satisfies Record<WorkStatus, string>

function urgency(item: WorkItem) {
  if (item.delivery?.unknown) return 0
  if (item.status === 'failed' || item.delivery?.failed) return 1
  return item.status === 'blocked' ? 2 : 3
}

// Keep the timeline in revision order. Only rearrange the visible attention
// lane, keeping the server's recency order when priorities tie.
export function workBoard(items: readonly WorkItem[]) {
  const board: Record<(typeof lanes)[WorkStatus], WorkItem[]> = {
    attention: [],
    ready: [],
    active: [],
    closed: [],
  }
  for (const item of items) board[lanes[item.status]].push(item)
  board.attention.sort((a, b) => urgency(a) - urgency(b))
  return board
}
export type WorkBoard = ReturnType<typeof workBoard>
