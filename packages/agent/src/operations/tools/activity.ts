import type { Workspace } from '@piteser/core'
import type { RoutingResult } from '@piteser/core/operations/classification'
import type { ToolActivity } from '@piteser/core/operations/tools'
import type { Agent } from '../../index.ts'
import { recentClassifications } from '../classifications.ts'
import { ownership } from '../ownership.ts'
import { projectWork } from '../work.ts'

type Work = NonNullable<ToolActivity['latestCompletion']>['work']

// A lookup, model call or Slack delivery may fail for many reasons. This
// evidence is distinct from a live credential check and never refreshes one.
export function toolActivity(agent: Agent, state: Workspace) {
  const activity = new Map<string, ToolActivity>()
  function record(
    id: string,
    sample: ToolActivity['sample'],
    outcome: 'completed' | 'failed' | 'uncertain',
    at: number,
    work?: Work,
    routing?: RoutingResult,
  ) {
    const summary: ToolActivity = activity.get(id) ?? {
      sample,
      completed: 0,
      failed: 0,
      uncertain: 0,
    }
    const field = {
      completed: 'latestCompletion',
      failed: 'latestFailure',
      uncertain: 'latestUncertain',
    } as const
    const key = field[outcome]
    summary[outcome]++
    if (!summary[key] || at > summary[key].at)
      summary[key] = { at, ...(work ? { work } : {}), ...(routing ? { routing } : {}) }
    activity.set(id, summary)
  }

  const items = projectWork(agent)
  const owners = ownership(agent.store, items)
  for (const run of agent.timeline().runs) {
    const work = owners.reference(run.kind, run.id, run.runId)
    if (!work) continue
    if (
      run.kind !== 'thread' &&
      run.finishedAt != null &&
      (run.status === 'completed' || run.status === 'failed')
    )
      record(run.kind === 'task' ? 'tasks' : 'board', run.kind, run.status, run.finishedAt, work)
    for (const call of run.calls)
      if (call.finishedAt != null && (call.status === 'completed' || call.status === 'failed'))
        record(call.provider, 'model', call.status, call.finishedAt, work)
  }
  for (const { call, work } of recentClassifications(agent.store, items, 30)) {
    if (call.finishedAt != null && (call.status === 'completed' || call.status === 'failed'))
      record(call.provider, 'model', call.status, call.finishedAt, work, call.routing)
  }
  const threads = new Set(state.threads.map((thread) => thread.id))
  for (const approval of state.approvals) {
    if (
      approval.action.kind !== 'search' ||
      approval.finishedAt == null ||
      (approval.status !== 'completed' && approval.status !== 'failed')
    )
      continue
    const work =
      approval.threadId && threads.has(approval.threadId)
        ? { kind: 'thread' as const, id: approval.threadId }
        : undefined
    record(approval.action.service, 'search', approval.status, approval.finishedAt, work)
  }

  // Count only acknowledgements for the owner's current Slack installation.
  // A later research update may change updatedAt without delivering anything.
  const visible = new Set(state.slackRequests?.map((request) => request.id))
  {
    const events = agent.store.db
      .prepare(`
      SELECT type, entity, created FROM (
        SELECT type, entity, created FROM events ORDER BY revision DESC LIMIT 1000
      ) WHERE type IN ('slack.reply_sent', 'slack.reply_failed', 'slack.delivery_unknown',
        'delivery.sent','delivery.failed','delivery.unknown')
    `)
      .all()
    for (const { type, entity, created } of events) {
      const id = String(entity)
      if (String(type).startsWith('delivery.')) {
        const receipt = agent.store.read('directReply', id)
        if (!receipt) continue
        const work = owners.reference('thread', receipt.threadId, id)
        if (work)
          record(
            receipt.source,
            receipt.source,
            type === 'delivery.sent'
              ? 'completed'
              : type === 'delivery.failed'
                ? 'failed'
                : 'uncertain',
            Number(created),
            work,
          )
        continue
      }
      if (visible.has(id))
        record(
          'slack',
          'slack',
          type === 'slack.reply_sent'
            ? 'completed'
            : type === 'slack.reply_failed'
              ? 'failed'
              : 'uncertain',
          Number(created),
          owners.reference('slack', id),
        )
    }
  }
  return activity
}
