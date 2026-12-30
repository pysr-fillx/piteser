import { randomUUID } from 'node:crypto'
import {
  boardReviewDue,
  brief,
  inboxKey,
  inboxState,
  inboxTarget,
  needsSlackCheck,
  type InboxCommand,
  type InboxRecord,
  type Workspace,
} from '@piteser/core'
import { propose } from './actions.ts'
import { AgentError, type Store } from './store.ts'

// Build from the same current, account-filtered projection as the paired app.
// Everything from validation through commit is synchronous, even on retry.
export function updateInbox(store: Store, key: string, cmd: InboxCommand, state: Workspace) {
  const now = Date.now()
  const { decisions, snoozed, records } = brief(state, now)
  const item = [...decisions, ...snoozed].find(
    (candidate) => candidate.kind === cmd.kind && candidate.value.id === cmd.id,
  )
  const stale = new AgentError('This item changed. Review the current request.', 409)
  if (!item) throw stale
  const id = inboxKey(item)
  const record = records.get(id)
  if (inboxTarget(item, record).expected !== cmd.expected) throw stale
  const inbox: InboxRecord = { ...record, id, stamp: randomUUID(), snooze: undefined }
  switch (cmd.type) {
    case 'inbox.snooze':
      if (!decisions.includes(item) || (item.kind === 'mention' && needsSlackCheck(item.value)))
        throw stale
      if (cmd.until <= now || cmd.until - now > 31 * 86_400_000)
        throw new AgentError('Choose a future time within the next 31 days.')
      inbox.snooze = { until: cmd.until, state: inboxState(item) }
      store.commit(key, { type: 'inbox.snoozed', inbox })
      return 'Snoozed.'
    case 'inbox.restore':
      if (!snoozed.includes(item)) throw stale
      store.commit(key, { type: 'inbox.restored', inbox })
      return 'Restored to Inbox.'
    case 'inbox.review':
      if (
        item.kind !== 'mention' ||
        item.assignment?.id !== cmd.runId ||
        !boardReviewDue(item.assignment, item.value, record)
      )
        throw stale
      inbox.reviewed = { runId: cmd.runId, at: now }
      store.commit(key, { type: 'inbox.reviewed', inbox })
      return 'Board review saved.'
    case 'inbox.search': {
      if (
        item.kind !== 'approval' ||
        item.value.action.kind !== 'search' ||
        item.value.status !== 'failed' ||
        record?.closedAt
      )
        throw stale
      // Preparing a new request cannot reuse the original approval. The owner
      // must explicitly review the exact query again before any external I/O.
      const approval =
        cmd.resolution === 'request'
          ? propose(item.value.action, 'web', item.value.threadId)
          : undefined
      if (approval && item.value.project) approval.project = item.value.project
      inbox.closedAt = now
      if (approval) inbox.replacementId = approval.id
      store.commit(
        key,
        { type: 'inbox.search_closed', inbox },
        ...(approval
          ? [{ type: 'approval.requested' as const, approval, replacementOf: item.value.id }]
          : []),
      )
      return approval ? 'New search ready for review.' : 'Search follow-up closed.'
    }
  }
}
