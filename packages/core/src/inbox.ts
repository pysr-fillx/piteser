import { z } from 'zod'
import { id, type Approval, type Task, type ThreadSummary, type Workspace } from './contracts.ts'
import type { DiscussionSummary } from './board.ts'
import { needsSlackCheck, slackCheckClosed, type SlackRequest } from './mentions.ts'

const kind = z.enum(['mention', 'approval', 'task'])
const target = { kind, id, expected: z.string().min(1).max(1024) }
export const inboxCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('inbox.snooze'), ...target, until: z.int().positive() }),
  z.strictObject({ type: z.literal('inbox.restore'), ...target }),
  z.strictObject({
    type: z.literal('inbox.review'),
    ...target,
    kind: z.literal('mention'),
    runId: id,
  }),
  z.strictObject({
    type: z.literal('inbox.search'),
    ...target,
    kind: z.literal('approval'),
    resolution: z.enum(['close', 'request']),
  }),
])

// This projection holds only review metadata. The original records remain the
// authority for what happened and which operations a device can request.
export const inboxRecord = z.strictObject({
  id: z.string().max(170),
  stamp: id,
  snooze: z.strictObject({ until: z.int().positive(), state: z.string().max(1024) }).optional(),
  reviewed: z.strictObject({ runId: id, at: z.int().nonnegative() }).optional(),
  closedAt: z.int().nonnegative().optional(),
  replacementId: id.optional(),
})
export type InboxRecord = z.infer<typeof inboxRecord>
export type InboxCommand = z.infer<typeof inboxCommand>
export type InboxFocus = { kind: z.infer<typeof kind>; id: string }
type Assignment = NonNullable<DiscussionSummary['assignment']>
export type BriefItem =
  | { kind: 'approval'; value: Approval }
  | { kind: 'task'; value: Task }
  | { kind: 'mention'; value: SlackRequest; assignment?: Assignment | undefined }

export function inboxKey(item: BriefItem) {
  return item.kind + ':' + item.value.id
}

// A new report, send, failed search or delegation must wake a sleeping item.
// Changes to display labels, votes, unrelated chats and clocks do not.
function itemState(item: BriefItem) {
  if (item.kind === 'approval') return item.value.status
  if (item.kind === 'task')
    return JSON.stringify([item.value.done, item.value.work?.id, item.value.work?.status])
  const { version, status, deciding, intent, research, resolved, boardQueued } = item.value
  return JSON.stringify([
    version,
    status,
    deciding,
    intent,
    research?.runId,
    research?.status,
    resolved,
    boardQueued,
    item.assignment?.id,
    item.assignment?.status,
  ])
}

export function inboxTarget(item: BriefItem, record?: InboxRecord) {
  return {
    kind: item.kind,
    id: item.value.id,
    expected: itemState(item) + '/' + (record?.stamp ?? ''),
  }
}

export function itemTime(item: BriefItem) {
  if (item.kind === 'mention')
    return Math.max(item.value.updatedAt, item.assignment?.updatedAt ?? 0)
  if (item.kind === 'approval')
    return item.value.finishedAt ?? item.value.decidedAt ?? item.value.createdAt
  return item.value.work?.finishedAt ?? item.value.work?.startedAt ?? item.value.createdAt
}

function newest(a: BriefItem, b: BriefItem) {
  return itemTime(b) - itemTime(a)
}

export function informationalFollowup(item: SlackRequest) {
  return (
    item.status === 'pending' &&
    item.intent === 'ignore' &&
    !!(item.observed || item.recovered || item.followupContext) &&
    !item.research
  )
}

export function boardReviewDue(
  assignment: Assignment | undefined,
  request: SlackRequest,
  record?: InboxRecord,
) {
  // Keep previously handled history quiet. A confirmed, automatic readiness
  // answer completes only the exact run it followed, never a later attempt.
  if (
    assignment?.status === 'completed' &&
    request.status === 'sent' &&
    (assignment.historical ||
      (request.automatic &&
        request.intent === 'readiness' &&
        request.readinessRunId === assignment.id))
  )
    return false
  return (
    !!assignment &&
    assignment.id !== record?.reviewed?.runId &&
    assignment.status !== 'running' &&
    assignment.status !== 'stopping'
  )
}

function lane(item: BriefItem, record?: InboxRecord) {
  if (item.kind === 'task') {
    if (item.value.done) return 'handled'
    return item.value.work?.status === 'completed' || item.value.work?.status === 'failed'
      ? 'decisions'
      : 'following'
  }
  if (item.kind === 'approval') {
    const { status, action } = item.value
    if (status === 'pending') return 'decisions'
    // A task takes over its own follow-up once a delegation starts.
    if (action.kind === 'search' || action.kind === 'memory') {
      if (status === 'running') return 'following'
      if (status === 'completed') return 'handled'
      if (status === 'failed' && action.kind === 'search' && !record?.closedAt) return 'decisions'
    }
    return
  }
  const value = item.value
  if (value.status === 'dismissed') return 'handled'
  if (value.status === 'sending' || value.deciding) return 'following'
  // A public acknowledgment doesn't sign off the independent private work.
  // Delivery problems and unanswered direct requests remain actionable.
  if (!slackCheckClosed(value) && !informationalFollowup(value)) return 'decisions'
  if (
    boardReviewDue(item.assignment, value, record) ||
    (value.research && !value.resolved && value.research.status !== 'running')
  )
    return 'decisions'
  if (
    value.boardQueued ||
    item.assignment?.status === 'running' ||
    item.assignment?.status === 'stopping' ||
    value.research?.status === 'running'
  )
    return 'following'
  return 'handled'
}

// Deterministic priority. Never allow sender text or a model's opinion of
// urgency to bury uncertain delivery. Preserve recency within each group.
export function priority(item: BriefItem, record?: InboxRecord) {
  if (item.kind === 'mention' && needsSlackCheck(item.value)) return 0
  const board =
    item.kind === 'mention' && boardReviewDue(item.assignment, item.value, record)
      ? item.assignment
      : undefined
  if (
    item.kind === 'approval' ||
    (item.kind === 'task' && item.value.work?.status === 'failed') ||
    (item.kind === 'mention' &&
      (item.value.status === 'failed' ||
        board?.status === 'failed' ||
        (!item.value.resolved && item.value.research?.status === 'failed')))
  )
    return 1
  if (
    item.kind === 'task' ||
    board?.status === 'completed' ||
    (!item.value.resolved && item.value.research?.status === 'completed')
  )
    return 2
  return 3
}

type Inputs = Pick<Workspace, 'tasks' | 'approvals' | 'threads' | 'slackRequests' | 'inbox'> &
  Partial<Pick<Workspace, 'discussions'>>

export function brief(state: Inputs, now = Date.now()) {
  const decisions: BriefItem[] = []
  const following: BriefItem[] = []
  const handled: BriefItem[] = []
  const snoozed: BriefItem[] = []
  const records = new Map(state.inbox?.map((record) => [record.id, record]))
  const groups = { decisions, following, handled }
  let nextWake: number | undefined
  function add(item: BriefItem) {
    const record = records.get(inboxKey(item))
    const group = lane(item, record)
    if (!group) return
    const snooze = record?.snooze
    if (group === 'decisions' && snooze && snooze.until > now && snooze.state === itemState(item)) {
      snoozed.push(item)
      nextWake = Math.min(nextWake ?? snooze.until, snooze.until)
    } else groups[group].push(item)
  }
  for (const value of state.tasks) add({ kind: 'task', value })
  for (const value of state.approvals) add({ kind: 'approval', value })
  let latest: ThreadSummary | SlackRequest | undefined
  for (const thread of state.threads) {
    if (thread.source !== 'web' && (!latest || thread.updatedAt > latest.updatedAt)) latest = thread
  }
  const posts = new Map(state.discussions?.map((post) => [post.id, post]))
  for (const value of state.slackRequests ?? []) {
    if (!latest || value.updatedAt > latest.updatedAt) latest = value
    const post = posts.get('brief-' + value.id)
    add({ kind: 'mention', value, assignment: post?.assignment })
  }
  return {
    decisions: decisions.sort(
      (a, b) =>
        priority(a, records.get(inboxKey(a))) - priority(b, records.get(inboxKey(b))) ||
        newest(a, b),
    ),
    following: following.sort(newest),
    handled: handled.sort(newest),
    snoozed: snoozed.sort(
      (a, b) => records.get(inboxKey(a))!.snooze!.until - records.get(inboxKey(b))!.snooze!.until,
    ),
    nextWake,
    records,
    latest,
  }
}

export { itemState as inboxState, lane as inboxLane }
