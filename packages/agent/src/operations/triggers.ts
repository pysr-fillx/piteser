import type { WorkItem } from '@piteser/core/operations/work'
import type { Store } from '../store.ts'
import { scopeKey, workRefOf } from './ownership.ts'

// A schedule can outlive its source. Link only an admitted, still-current
// lifetime. A later record reusing the same ID did not fire this check.
const currentTrigger = `
  e.type IN ('task.reported','task.failed','discussion.completed')
  AND NOT EXISTS (SELECT 1 FROM events d WHERE d.entity=e.entity
    AND d.revision > e.revision AND d.type=substr(e.type,1,instr(e.type,'.')-1) || '.deleted')
`

type ReferenceIndex = ReadonlyMap<string, WorkItem>

function sourceOf(visible: ReferenceIndex, type: unknown, entity: unknown) {
  const kind = type === 'discussion.completed' ? 'discussion' : 'task'
  return visible.get(scopeKey(kind, String(entity)))
}

export function triggeringWork(
  store: Store,
  visible: ReferenceIndex,
  revision: number | undefined,
) {
  if (!revision) return
  const row = store.db
    .prepare(`SELECT e.type,e.entity FROM events e WHERE e.revision=? AND ${currentTrigger}`)
    .get(revision)
  if (!row) return
  const item = sourceOf(visible, row.type, row.entity)
  return item && workRefOf(item)
}

// Attach links in both directions for visible work only. The original
// event revision, not a name or timestamp, establishes the relationship.
export function connectTriggeredWork(store: Store, byKey: ReferenceIndex) {
  const links = store.db
    .prepare(`
    SELECT origin.kind, origin.id AS result, e.type, e.entity FROM entities origin
    JOIN events e ON e.revision=origin.data->>'$.scheduleOrigin.sourceRevision'
    WHERE origin.kind IN ('discussion','question') AND ${currentTrigger}
    ORDER BY e.revision DESC
  `)
    .all()
  if (!links.length) return
  function link(parent: WorkItem, relation: 'trigger' | 'followup', other: WorkItem) {
    const { kind, id, title, status, source } = other
    ;(parent.related ??= []).push({ kind, id, title, status, source, relation })
  }
  for (const { kind, entity, type, result } of links) {
    const origin = sourceOf(byKey, type, entity)
    const outcome = byKey.get(scopeKey(String(kind), String(result)))
    if (!origin || !outcome || outcome === origin) continue
    link(origin, 'followup', outcome)
    link(outcome, 'trigger', origin)
  }
}
