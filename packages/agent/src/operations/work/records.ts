import { discussionRun } from '@piteser/core'
import { scopedTurns, type TurnReference } from '../turn.ts'
import type { Store } from '../../store.ts'

// Read metadata omitted by the normal summaries in bulk. The Work API never
// needs to materialize conversation histories, attachments, patches or replies.
export function turnReferences(store: Store) {
  const threads = new Map<string, { latest: string | null; turns: TurnReference[] }>()
  const rows = store.db
    .prepare(`
    SELECT id, data ->> '$.turns[#-1].id' AS latest FROM entities WHERE kind='thread'
  `)
    .iterate()
  for (const { id, latest } of rows)
    threads.set(String(id), { latest: typeof latest === 'string' ? latest : null, turns: [] })
  for (const record of scopedTurns(store)) threads.get(record.thread)?.turns.push(record)
  return threads
}

export function currentRuns(store: Store) {
  const rows = store.db
    .prepare(`
    SELECT id, data ->> '$.run' AS run
    FROM entities WHERE kind='discussion' AND data ->> '$.run' IS NOT NULL
  `)
    .all()
  return new Map(
    rows.map((row) => [String(row.id), discussionRun.parse(JSON.parse(String(row.run)))]),
  )
}

// Tasks have no updatedAt field. Read the timestamp of the version that's
// actually on screen, including reassignment, dependency edits and reopen.
export function taskUpdates(store: Store) {
  const rows = store.db
    .prepare(`
    SELECT id, created FROM entities JOIN events ON version=revision
    WHERE kind='task'
  `)
    .all()
  return new Map(rows.map((row) => [String(row.id), Number(row.created)]))
}
