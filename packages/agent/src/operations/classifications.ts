import { slackClassification } from '@piteser/core/operations/classification'
import type { WorkItem } from '@piteser/core/operations/work'
import type { Store } from '../store.ts'
import { workRefOf } from './ownership.ts'

// Filter by the current installation's receipts before applying the limit.
// A follow-up has its own invocation but shares the original Work link.
export function* recentClassifications(store: Store, work: WorkItem[], limit: number) {
  const visible = new Map<string, WorkItem>()
  for (const item of work) {
    if (item.kind !== 'slack') continue
    visible.set(item.id, item)
    for (const ref of item.aliases) if (ref.kind === 'slack') visible.set(ref.id, item)
  }
  if (!visible.size) return
  const rows = store.db
    .prepare(`
    SELECT e.revision, c.data FROM events e
    JOIN entities c ON c.kind='slackClassification' AND c.id=e.entity
    WHERE e.type='slack.classification_started'
      AND e.entity IN (SELECT value FROM json_each(?))
    ORDER BY e.revision DESC LIMIT ?
  `)
    .iterate(JSON.stringify([...visible.keys()]), limit)
  for (const row of rows) {
    const { id, runId, call } = slackClassification.parse(JSON.parse(String(row.data)))
    const item = visible.get(id)
    if (item) yield { revision: Number(row.revision), runId, work: workRefOf(item), call }
  }
}
