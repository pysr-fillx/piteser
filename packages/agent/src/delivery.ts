import { deliveryAssess, directTarget } from '@piteser/core'
import { z } from 'zod'
import type { Store } from './store.ts'

// Never copy a raw destination, message, reply or error into the journal.
export const directReply = directTarget.extend({
  status: z.enum(['sending', 'sent', 'unknown', 'failed']),
  updatedAt: z.int().nonnegative(),
})
export type DirectReply = z.infer<typeof directReply>
export type ReplyObserver = (status: DirectReply['status']) => boolean

// This is a separate observation of the exact unknown provider revision.
// An owner's check cannot change a provider outcome or grant a new claim.
export const directAssessment = deliveryAssess.omit({ type: true }).extend({
  at: z.int().nonnegative(),
})
type Target = z.infer<typeof directTarget>

// The entity version identifies its own journal event. Scope all observations
// to the live turn's lifetime, including after a native thread ID is reused.
export function* directAttempts(store: Store, filter?: string | Set<string>) {
  const exact = typeof filter === 'string'
  const rows = store.db
    .prepare(`
      SELECT d.data, d.version, w.revision AS started, a.data AS checked, a.version AS checkedAt
      FROM entities d
      JOIN turn_work w ON w.thread=d.data->>'threadId' AND w.entry=d.id
        AND w.source=d.data->>'source' AND w.status='completed' AND w.revision<d.version
      LEFT JOIN entities a ON a.kind='directAssessment' AND a.id=d.id
        AND a.data->>'threadId'=w.thread AND a.data->>'source'=w.source
        AND a.data->>'revision'=d.version AND d.data->>'status'='unknown'
      WHERE d.kind='directReply'
      ${exact ? 'AND d.id=?' : filter ? 'AND w.thread IN (SELECT value FROM json_each(?))' : ''}
      ORDER BY d.version DESC
    `)
    .iterate(...(exact ? [filter] : filter ? [JSON.stringify([...filter])] : []))
  for (const row of rows) {
    const checked = row.checked
      ? directAssessment.parse(JSON.parse(String(row.checked)))
      : undefined
    yield {
      ...directReply.parse(JSON.parse(String(row.data))),
      revision: Number(row.version),
      started: Number(row.started),
      assessment: checked && {
        observation: checked.observation,
        at: checked.at,
        revision: Number(row.checkedAt),
      },
    }
  }
}
export type DirectAttempt = ReturnType<typeof directAttempts> extends Generator<infer T> ? T : never

// Require the exact committed run from this provider, even if a legacy
// conversation also contains private web turns with the same client ID.
function liveTurn(store: Store, { id, threadId, source }: Target) {
  return store.db
    .prepare(`
      SELECT w.revision FROM turn_work w
      JOIN entities t ON t.kind='thread' AND t.id=w.thread AND t.data->>'source'=w.source
      JOIN events e ON e.revision=w.revision AND e.entity=w.thread AND e.type='run.started'
        AND e.command=w.source || ':' || w.entry
      WHERE w.thread=$threadId AND w.entry=$id AND w.source=$source AND w.status='completed'
        AND (SELECT count(*)=1 AND max(value->>'status'='completed')
             FROM json_each(t.data,'$.turns') WHERE value->>'id'=$id)
        AND NOT EXISTS (SELECT 1 FROM events other
          WHERE other.entity=w.thread AND other.type='run.started' AND other.revision!=w.revision
            AND other.command IN ('web:' || $id, 'slack:' || $id, 'telegram:' || $id))
        AND NOT EXISTS (SELECT 1 FROM events removed
          WHERE removed.type='thread.deleted' AND removed.entity=w.thread AND removed.revision>w.revision)
    `)
    .get({ id, source, threadId })
}

// Called inside Store.commit's write transaction, before appending a fact.
// Two paired devices reviewing the same version cannot both close the check.
export function canAssess(store: Store, check: z.infer<typeof directAssessment>) {
  const { id, threadId, source, revision } = check
  const turn = liveTurn(store, check)
  if (!turn || Number(turn.revision) >= revision) return false
  return !!store.db
    .prepare(`
      SELECT 1 FROM entities d
      JOIN events e ON e.revision=d.version AND e.entity=d.id AND e.type='delivery.unknown'
      WHERE d.kind='directReply' AND d.id=$id AND d.version=$revision
        AND d.data->>'source'=$source AND d.data->>'threadId'=$threadId
        AND d.data->>'status'='unknown'
        AND NOT EXISTS (SELECT 1 FROM entities WHERE kind='directAssessment' AND id=d.id)
    `)
    .get({ id, threadId, source, revision })
}

// One claim and at most one terminal observation per generated DM. A late
// callback cannot resurrect a deleted conversation or steal a newer turn.
export function recordDirectReply(
  store: Store,
  { id, threadId, source }: Target,
  status: DirectReply['status'],
) {
  const target = { id, threadId, source }
  if (!store.db.isOpen || !directTarget.safeParse(target).success) return false
  const previous = store.read('directReply', id)
  if (status === 'sending') {
    if (previous) return false
  } else if (
    !previous ||
    previous.status !== 'sending' ||
    previous.threadId !== threadId ||
    previous.source !== source
  )
    return false
  if (!liveTurn(store, target)) return false
  store.commit(null, {
    type: `delivery.${status}`,
    directReply: { ...target, status, updatedAt: Date.now() },
  })
  return true
}

// A process restart has no evidence of what the transport accepted. A
// recovered claim is never submitted to either provider a second time.
export function recoverDirectReplies(store: Store) {
  const pending = store.db
    .prepare(`
    SELECT data FROM entities WHERE kind='directReply' AND data ->> 'status'='sending'
  `)
    .all()
  for (const row of pending)
    recordDirectReply(store, directReply.parse(JSON.parse(String(row.data))), 'unknown')
}
