import type { Approval, SlackRequest, Task, ThreadSummary, Workspace } from '@piteser/core'
import { informationalFollowup } from './mention.ts'

export type BriefItem =
  | { kind: 'approval'; value: Approval }
  | { kind: 'task'; value: Task }
  | { kind: 'mention'; value: SlackRequest }

export function itemTime(item: BriefItem) {
  if (item.kind === 'mention') return item.value.updatedAt
  const work = item.kind === 'task' ? item.value.work : undefined
  return work?.finishedAt ?? work?.startedAt ?? item.value.createdAt
}

function newest(a: BriefItem, b: BriefItem) {
  return itemTime(b) - itemTime(a)
}

// One decision can produce an approval, a task and a report. The task is the
// source of truth once it exists. A report still needs the owner's sign-off.
export function brief(state: Pick<Workspace, 'tasks' | 'approvals' | 'threads' | 'slackRequests'>) {
  const decisions: BriefItem[] = []
  const following: BriefItem[] = []
  const handled: BriefItem[] = []
  for (const value of state.tasks) {
    const item = { kind: 'task', value } as const
    if (value.done) handled.push(item)
    else if (value.work?.status === 'completed' || value.work?.status === 'failed')
      decisions.push(item)
    else following.push(item)
  }
  for (const value of state.approvals) {
    const item = { kind: 'approval', value } as const
    if (value.status === 'pending') decisions.push(item)
    else if (value.action.kind === 'search' || value.action.kind === 'memory') {
      if (value.status === 'running') following.push(item)
      if (value.status === 'completed') handled.push(item)
    }
  }

  // Workspace order can reflect pinning and renames. Choose the latest
  // channel update without changing which private conversation is active.
  let latest: ThreadSummary | SlackRequest | undefined
  for (const thread of state.threads) {
    if (thread.source !== 'web' && (!latest || thread.updatedAt > latest.updatedAt)) latest = thread
  }
  for (const value of state.slackRequests ?? []) {
    if (!latest || value.updatedAt > latest.updatedAt) latest = value
    const item = { kind: 'mention', value } as const
    // Acknowledging a request and deciding how to handle it are separate steps.
    if (
      value.status === 'dismissed' ||
      informationalFollowup(value) ||
      (value.status === 'sent' && (!value.research || value.resolved))
    )
      handled.push(item)
    else if (value.status === 'sending' || value.deciding) following.push(item)
    else decisions.push(item)
  }
  return {
    decisions: decisions.sort(newest),
    following: following.sort(newest),
    handled: handled.sort(newest),
    latest,
  }
}
