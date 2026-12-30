import { id, thread, turn, type Approval, type InboxRecord } from '@piteser/core'
import { z } from 'zod'
import type { Store } from '../store.ts'

const reference = z.object({
  thread: id,
  entry: id,
  source: thread.shape.source,
  created: z.number(),
  status: turn.shape.status,
  approval: id.nullable(),
  draft: id.nullable(),
  question: id.nullable(),
  owner_kind: z.enum(['discussion', 'task']).nullable(),
  owner_id: id.nullable(),
})
export type TurnReference = z.infer<typeof reference>

export function turnIntake({ thread, entry }: TurnReference) {
  return { kind: 'thread' as const, id: thread, entry }
}

// An owner can request another search from a failed search's review panel.
// Each approval is fresh. Only an explicit replacement link can carry its
// Work and Intake attribution forward, including a DM reviewed on the web.
export function approvalTrail(
  original: Approval,
  actions: ReadonlyMap<string, Approval>,
  inbox: ReadonlyMap<string, InboxRecord>,
) {
  const trail = [original]
  let current = original
  while (current.status === 'failed' && current.action.kind === 'search') {
    const record = inbox.get('approval:' + current.id)
    if (!record?.closedAt || !record.replacementId) break
    const next = actions.get(record.replacementId)
    if (
      !next ||
      next.threadId !== original.threadId ||
      next.source !== 'web' ||
      next.project !== original.project ||
      next.action.kind !== 'search' ||
      next.action.service !== current.action.service ||
      next.action.query !== current.action.query ||
      trail.includes(next)
    )
      break
    trail.push(next)
    current = next
  }
  return trail
}

// A legacy private continuation can use a channel thread and even reuse its
// turn ID. Recheck the current source and all possible receipt keys. No chat
// text, provider address or raw command leaves SQLite.
export function* scopedTurns(store: Store) {
  const rows = store.db
    .prepare(`
    SELECT w.* FROM turn_work w
    JOIN entities t ON t.kind='thread' AND t.id=w.thread AND t.data->>'source'=w.source
    JOIN events s ON s.revision=w.revision AND s.type='run.started'
      AND s.entity=w.thread AND s.command=w.source || ':' || w.entry
    WHERE NOT EXISTS (SELECT 1 FROM events other
      WHERE other.entity=w.thread AND other.type='run.started' AND other.revision!=w.revision
        AND other.command IN ('web:' || w.entry, 'slack:' || w.entry, 'telegram:' || w.entry))
    ORDER BY w.revision
  `)
    .iterate()
  for (const row of rows) yield reference.parse(row)
}
