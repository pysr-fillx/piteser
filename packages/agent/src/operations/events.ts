import { timelineRun, type Approval } from '@piteser/core'
import {
  activityEvents,
  activityPageSize,
  type ActivityQuery,
  type ActivityEntry,
  type ActivityType,
} from '@piteser/core/operations/activity'
import { workPageSize, type WorkItem } from '@piteser/core/operations/work'
import type { Agent } from '../index.ts'
import { directAttempts, type DirectAttempt } from '../delivery.ts'
import { ownership, scopeKey } from './ownership.ts'
import { approvalTrail } from './turn.ts'
import type { Store } from '../store.ts'

// Build only from the authorized Work projection. Never join by title, agent
// name, timestamp, bare provider ID or a message in the same Slack channel.
function indexWork(
  store: Store,
  items: WorkItem[],
  approvals: Approval[],
  include: (item: WorkItem) => boolean,
) {
  const { targets: visible, turn, approvals: origins, questions } = ownership(store, items)
  const targets = new Map(visible)
  const actions = new Map<string, Approval>()
  const byId = new Map(approvals.map((action) => [action.id, action]))
  const inbox = new Map(store.list('inbox').map((record) => [record.id, record]))
  const ids = new Set<string>()
  function register(kind: string, id: string, work: WorkItem) {
    if (include(work)) ids.add(id)
    targets.set(scopeKey(kind, id), work)
  }
  for (const item of items) {
    if (include(item)) {
      ids.add(item.id)
      for (const alias of item.aliases) if (alias.kind !== 'thread') ids.add(alias.id)
      if (item.intake?.kind === 'thread') ids.add(item.intake.id)
    }
  }
  for (const action of approvals) {
    const origin = origins.get(action.id)
    const task = action.taskId ? targets.get(scopeKey('task', action.taskId)) : undefined
    const work = action.threadId ? origin?.work : task
    // An unscoped private continuation can propose an action inside a DM.
    // Only the exact recorded turn may contribute that proposal's events.
    if (!work || (action.taskId && task !== work)) continue
    if (action.threadId && (origin?.intake.id !== action.threadId || action.source !== work.source))
      continue
    for (const step of approvalTrail(action, byId, inbox)) {
      actions.set(step.id, step)
      if (origin) origins.set(step.id, origin)
      register('approval', step.id, work)
    }
  }
  return { ids, targets, turn, actions, origins, questions }
}

// Both the detailed trace and the timeline strip use the same ownership,
// source and deletion rules. Timeline reads never load model call payloads.
export function* recordedEvents(
  agent: Agent,
  all: WorkItem[],
  include: (item: WorkItem) => boolean,
  query: Pick<ActivityQuery, 'stage' | 'before'>,
  compact = false,
) {
  const { store } = agent
  const {
    ids,
    targets,
    turn: lookupTurn,
    actions,
    origins,
    questions,
  } = indexWork(store, all, agent.scope.visibleApprovals(), include)
  if (!ids.size) return
  const direct = new Map<string, DirectAttempt>()
  if (!query.stage || query.stage === 'delivery') {
    for (const receipt of directAttempts(store, ids)) {
      const parent = lookupTurn(receipt.threadId, receipt.id)
      if (!parent || parent.source !== receipt.source || !include(parent)) continue
      ids.add(receipt.id)
      direct.set(receipt.id, receipt)
      targets.set(scopeKey('delivery', receipt.id), parent)
    }
  }
  const names = (Object.keys(activityEvents) as ActivityType[]).filter(
    (name) => !query.stage || activityEvents[name][0] === query.stage,
  )
  // Keep tombstones in the descending stream even *above* the cursor: if an
  // ID was reused, a page of older records must never reveal its old lifetime.
  const rows = store.db
    .prepare(`
    SELECT e.revision, e.type, e.entity, e.created, ${compact ? 'NULL' : 'x.data'} AS span, coalesce(x.run,w.entry) AS run
    FROM events e LEFT JOIN execution x ON x.revision=e.revision
    LEFT JOIN turn_work w ON w.revision=e.revision
    WHERE e.entity IN (SELECT value FROM json_each(?))
      AND (e.type IN ('task.deleted', 'discussion.deleted', 'thread.deleted', 'approval.deleted')
        OR (e.revision < ? AND e.type IN (SELECT value FROM json_each(?))))
    ORDER BY e.revision DESC LIMIT ?
  `)
    .iterate(
      JSON.stringify([...ids]),
      query.before ?? Number.MAX_SAFE_INTEGER,
      JSON.stringify(names),
      compact ? activityPageSize * workPageSize : -1,
    )
  const deleted = new Set<string>()
  for (const row of rows) {
    const name = String(row.type)
    const id = String(row.entity)
    const domain = name.split('.')[0]!
    const key = scopeKey(
      domain === 'action' ? 'approval' : domain === 'run' ? 'thread' : domain,
      id,
    )
    if (name.endsWith('.deleted')) {
      deleted.add(key)
      continue
    }
    if (deleted.has(key)) continue
    const work = domain === 'run' ? lookupTurn(id, String(row.run)) : targets.get(key)
    if (!work || !include(work)) continue
    const receipt = domain === 'delivery' ? direct.get(id) : undefined
    if (receipt && Number(row.revision) <= receipt.started) continue
    if (name === 'delivery.assessed' && receipt?.assessment?.revision !== Number(row.revision))
      continue
    const rowData: ActivityEntry = {
      revision: Number(row.revision),
      at: Number(row.created),
      type: name as ActivityType,
      work: { kind: work.kind, id: work.id },
      source: work.source,
    }
    if (compact) {
      yield { work, entry: rowData }
      continue
    }
    // A Work link can resolve to the most urgent request in a conversation.
    // The event link always goes to its own arrival, even after a later reply.
    if (domain === 'run') {
      if (typeof row.run !== 'string') continue
      rowData.intake = { kind: 'thread', id, entry: row.run }
    } else if (receipt) {
      rowData.intake = { kind: 'thread', id: receipt.threadId, entry: id }
      if (name === 'delivery.assessed') rowData.observation = receipt.assessment?.observation
    } else if (domain === 'slack') {
      rowData.intake = { kind: 'slack', id }
      // The queue receipt can exist without a call. Count the actual
      // invocation once, on its own start revision, even after completion.
      if (name === 'slack.classification_started')
        rowData.classification = store.read('slackClassification', id)?.call
    } else if (work.kind === 'slack' && domain === 'discussion' && id.startsWith('brief-')) {
      const request = id.slice('brief-'.length)
      if (targets.get(scopeKey('slack', request)) === work)
        rowData.intake = { kind: 'slack', id: request }
    } else if (domain === 'question') {
      rowData.intake = questions.get(id)?.intake ?? work.intake
    } else if (domain === 'action' || domain === 'approval') {
      rowData.intake = origins.get(id)?.intake
    } else if (
      (domain === 'task' && work.intake?.kind === 'command') ||
      ((domain === 'task' || domain === 'discussion') && work.intake?.kind === 'thread')
    ) {
      rowData.intake = work.intake
    }
    if (row.span) {
      // Exactly one span, attached to the start revision. Terminal journal
      // events remain visible, but never add their durations or usage twice.
      const { status, startedAt, finishedAt, calls } = timelineRun.parse(
        JSON.parse(String(row.span)),
      )
      rowData.run = { status, startedAt, finishedAt, calls }
    }
    if (domain === 'approval' || domain === 'action') {
      const operation = actions.get(id)?.action
      rowData.action = operation?.kind
      if (operation?.kind === 'search') rowData.service = operation.service
    }
    yield { work, entry: rowData }
  }
}

export function addRecentEvents(agent: Agent, all: WorkItem[], visible: WorkItem[]) {
  // Event strips are request-specific. They must not mutate the work
  // snapshot shared by Kanban, Intake and the other inspectors.
  const page = new Map<WorkItem, NonNullable<WorkItem['events']>>()
  for (const item of visible) page.set(item, [])
  for (const { work, entry } of recordedEvents(agent, all, (item) => page.has(item), {}, true)) {
    const events = page.get(work)!
    if (events.length < activityPageSize) events.push({ type: entry.type, at: entry.at })
  }
  return visible.map((item) => ({ ...item, events: page.get(item)!.reverse() }))
}
