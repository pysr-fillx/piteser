import type { DatabaseSync } from 'node:sqlite'
import type { HistoryHit, HistoryPage, HistoryQuery, ResultMark } from '@piteser/core'
import type { DomainEvent } from './store.ts'

export const resultKey = ({ kind, id }: Pick<ResultMark, 'kind' | 'id'>) => kind + ':' + id

// One pending result per destination, shared by the owner's paired devices.
// Older installs start caught up. Only a new final event creates an unread row.
// Store no message text here, and never change the conversation's own version.
export function projectResult(db: DatabaseSync, fact: DomainEvent, revision: number) {
  let result: ResultMark
  if (fact.type === 'run.completed' || fact.type === 'run.failed') {
    const turn = fact.thread.turns.at(-1)
    if (fact.thread.source !== 'web' || !turn || turn.approvalId || turn.questionId) return
    const starts = db
      .prepare(
        "SELECT command FROM events WHERE type='run.started' AND entity=? AND command IN (?,?,?)",
      )
      .all(fact.thread.id, 'web:' + turn.id, 'slack:' + turn.id, 'telegram:' + turn.id)
    if (starts.length !== 1 || starts[0]?.command !== 'web:' + turn.id) return
    result = {
      kind: 'thread',
      id: fact.thread.id,
      entryId: turn.id,
      revision,
      failed: fact.type === 'run.failed',
    }
  } else if (fact.type === 'discussion.completed' || fact.type === 'discussion.failed') {
    const { id, run, comments } = fact.discussion
    if (!run) return
    const failed = fact.type === 'discussion.failed'
    const entryId = failed ? run.id : comments.findLast((c) => c.runId === run.id)?.id
    if (!entryId) return
    result = { kind: 'discussion', id, entryId, revision, failed }
  } else if (fact.type === 'discussion.started') {
    // A retry replaces the previous failure notice. Completed comments remain.
    db.prepare("DELETE FROM entities WHERE kind='unread' AND id=? AND data ->> 'failed' = 1").run(
      'discussion:' + fact.discussion.id,
    )
    return
  } else if (fact.type === 'thread.deleted' || fact.type === 'discussion.deleted') {
    db.prepare("DELETE FROM entities WHERE kind='unread' AND id=?").run(
      (fact.type === 'thread.deleted' ? 'thread:' : 'discussion:') + fact.id,
    )
    return
  } else return
  db.prepare("INSERT OR REPLACE INTO entities(kind,id,data,version) VALUES('unread',?,?,?)").run(
    resultKey(result),
    JSON.stringify(result),
    revision,
  )
}

const pageSize = 20
type Position = NonNullable<HistoryPage['next']>

// Stable even if another device pins a chat, renames it or starts a new turn.
function order(a: Position, b: Position) {
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt
  if (a.turnId !== b.turnId) return a.turnId < b.turnId ? 1 : -1
  return a.side === b.side ? 0 : a.side === 'reply' ? -1 : 1
}

// Search on explicit request. Read the original projections so deletion takes
// effect immediately and no transcript copies survive in a separate index.
export function searchHistory(db: DatabaseSync, { query, after }: HistoryQuery): HistoryPage {
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
  const rows = db
    .prepare(`
    SELECT e.id AS threadId, t.value ->> 'id' AS turnId,
      t.value ->> 'createdAt' AS createdAt, t.value ->> 'prompt' AS prompt,
      t.value ->> 'reply' AS reply
    FROM entities e JOIN json_each(e.data, '$.turns') t
      JOIN events s ON s.command='web:' || (t.value ->> 'id') AND s.entity=e.id
    WHERE e.kind = 'thread' AND e.data ->> 'source' = 'web'
      AND s.type='run.started'
      AND NOT EXISTS (SELECT 1 FROM events other WHERE other.entity=e.id AND other.type='run.started'
        AND other.command IN ('slack:' || (t.value ->> 'id'), 'telegram:' || (t.value ->> 'id')))
      AND t.value ->> 'status' = 'completed'
      AND t.value ->> 'approvalId' IS NULL AND t.value ->> 'boardDraft' IS NULL
      AND t.value ->> 'questionId' IS NULL
  `)
    .iterate()
  // Keep a bounded page rather than sorting every matching message in SQLite.
  const hits: HistoryHit[] = []
  let more = false
  for (const row of rows) {
    for (const side of ['reply', 'prompt'] as const) {
      const message = String(row[side])
      const found = pattern.exec(message)
      if (!found) continue
      const at = { turnId: String(row.turnId), createdAt: Number(row.createdAt), side }
      if (after && order(at, after) <= 0) continue
      const atIndex = hits.findIndex((hit) => order(at, hit) < 0)
      if (hits.length === pageSize) {
        more = true
        if (atIndex === -1) continue
        hits.pop()
      }
      const start = Math.max(0, found.index - 55)
      const end = found.index + found[0].length
      hits.splice(atIndex === -1 ? hits.length : atIndex, 0, {
        ...at,
        threadId: String(row.threadId),
        before: (start ? '…' : '') + message.slice(start, found.index).toWellFormed(),
        match: found[0],
        after: message.slice(end, end + 85).toWellFormed() + (message.length > end + 85 ? '…' : ''),
      })
    }
  }
  if (!more) return { hits }
  const { createdAt, turnId, side } = hits.at(-1)!
  return { hits, next: { createdAt, turnId, side } }
}
