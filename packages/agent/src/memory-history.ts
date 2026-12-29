import { createHash, randomUUID } from 'node:crypto'
import { memoryReviewSize, type Command, type MemoryHistoryPreview } from '@piteser/core'
import { learnFromPrompt, normalizeMemory, preferenceKey } from './learn.ts'
import type { MemoryIndex } from './recall.ts'
import { AgentError, type DomainEvent, type Store } from './store.ts'

type Suggestion = MemoryHistoryPreview['candidates'][number] & {
  threadId: string
  turnId: string
  startRevision: number
  completed: number
  key?: string
}

function suggest(prompt: string) {
  const [fact] = learnFromPrompt(prompt)
  const key = preferenceKey(fact?.text ?? prompt)
  if (key) return { text: fact?.text ?? prompt, key }
  return fact
}

// A traceable edit or removal only rules out its own earlier copies. The
// journal deliberately keeps no text. If the original is gone and we cannot
// tell what the owner removed, start after that change to avoid restoring it.
// Imports already have a durable review position, including skipped items.
function exclusions(store: Store, through: number) {
  const changed = store.db
    .prepare(`
    SELECT entity, max(revision) AS revision FROM events
    WHERE revision > ? AND (type='memory.forgotten' OR (type='memory.updated' AND command IS NOT NULL))
      AND entity NOT IN (SELECT entity FROM events WHERE type='memory.imported')
    GROUP BY entity
  `)
    .all(through)
  const pending = new Map(changed.map((row) => [String(row.entity), Number(row.revision)]))
  const excludedThrough = new Map<string, number>()
  let after = 0
  if (pending.size) {
    const receipts = store.db
      .prepare(`
      SELECT receipt.value AS id, t.value ->> 'prompt' AS prompt
      FROM entities e JOIN json_each(e.data,'$.turns') t
        JOIN json_each(t.value,'$.learnedMemoryIds') receipt
        JOIN events s ON s.command='web:' || (t.value ->> 'id') AND s.entity=e.id
      WHERE e.kind='thread' AND e.data ->> 'source'='web' AND e.data ->> 'project' IS NULL
        AND coalesce(e.data ->> 'botId','piteser')='piteser' AND s.type='run.started'
    `)
      .iterate()
    const linked = new Set<string>()
    for (const row of receipts) {
      const id = String(row.id)
      const changedAt = pending.get(id)
      if (!changedAt) continue
      const fact = suggest(String(row.prompt))
      if (!fact) continue
      linked.add(id)
      const key = fact.key ?? normalizeMemory(fact.text)
      excludedThrough.set(key, Math.max(changedAt, excludedThrough.get(key) ?? 0))
    }
    for (const [id, revision] of pending) if (!linked.has(id)) after = Math.max(after, revision)
  }
  return { excludedThrough, after }
}

// A legacy thread's source describes its *first* message. Require a matching
// web command receipt for this exact turn too. Never read another channel,
// include a bot reply as input, or send the archived conversation to a model.
function scan(store: Store, index: MemoryIndex, enabled: boolean) {
  if (!enabled) throw new AgentError('Resume automatic memory to review past chats.', 409)
  const revision = store.revision
  const through = store.read('memoryReview', 'history')?.through ?? 0
  const { excludedThrough, after } = exclusions(store, through)
  // Earlier versions did not journal the value of the automatic switch.
  // Only the period before the first change is provably enabled for those turns.
  const toggle = store.db
    .prepare("SELECT min(revision) AS first FROM events WHERE type='memory.automatic_changed'")
    .get()
  const firstToggle = Number(toggle?.first ?? revision + 1)
  const rows = store.db
    .prepare(`
    SELECT e.id AS threadId, t.value ->> 'id' AS turnId,
           t.value ->> 'prompt' AS prompt, t.value ->> 'createdAt' AS createdAt,
           s.revision AS startRevision, done.revision AS completed
    FROM entities e JOIN json_each(e.data, '$.turns') t
      JOIN events s ON s.command = 'web:' || (t.value ->> 'id') AND s.entity = e.id
      JOIN events done ON done.revision = (
        SELECT min(revision) FROM events WHERE entity=e.id AND revision > s.revision
          AND type IN ('run.completed','run.cancelled','run.failed','run.started')
      )
    WHERE e.kind='thread' AND e.data ->> 'source' = 'web' AND e.data ->> 'project' IS NULL
      AND done.type='run.completed' AND done.revision > ?
      AND coalesce(e.data ->> 'botId','piteser') = 'piteser'
      AND s.type = 'run.started' AND s.revision > ?
      AND NOT EXISTS (SELECT 1 FROM events other WHERE other.entity=e.id AND other.type='run.started'
        AND other.command IN ('slack:' || (t.value ->> 'id'), 'telegram:' || (t.value ->> 'id')))
      AND t.value ->> 'status' = 'completed'
      AND t.value ->> 'attachments' IS NULL AND t.value ->> 'approvalId' IS NULL
      AND t.value ->> 'learnedMemoryIds' IS NULL
      AND (t.value ->> 'memoryReviewable' = 1 OR (
        json_type(t.value,'$.memoryReviewable') IS NULL AND done.revision < ?
        AND t.value ->> 'reply' NOT IN ('That specialist is unavailable. Choose another bot.',
                                        'That search service is not connected on this server.')
      ))
    ORDER BY s.revision DESC
  `)
    .iterate(through, after, firstToggle)

  let checked = 0
  const seen = new Set<string>()
  const candidates: Suggestion[] = []
  for (const row of rows) {
    checked++
    const fact = suggest(String(row.prompt))
    if (!fact) continue
    // Walk newest first so an older meaning can never replace a correction,
    // including when the latest definition already exists in saved memory.
    const startRevision = Number(row.startRevision)
    const key = fact.key ?? normalizeMemory(fact.text)
    if (seen.has(key) || startRevision <= (excludedThrough.get(key) ?? 0)) continue
    seen.add(key)
    if (index.hasText(fact.text) || (fact.key && index.definition(fact.key))) continue
    const id = createHash('sha256')
      .update(
        JSON.stringify([revision, startRevision, row.threadId, row.turnId, fact.text, fact.key]),
      )
      .digest('base64url')
    candidates.push({
      id,
      ...fact,
      source: 'web',
      createdAt: Number(row.createdAt),
      threadId: String(row.threadId),
      turnId: String(row.turnId),
      startRevision,
      completed: Number(row.completed),
    })
  }

  // Runs within a chat finish in order, but a different chat can be slower.
  // Advance by completion so an in-flight message stays eligible for next time.
  candidates.sort((a, b) => a.completed - b.completed)
  return {
    revision,
    checked,
    candidates: candidates.slice(0, memoryReviewSize),
    more: candidates.length > memoryReviewSize,
  }
}

export function historyPreview(
  store: Store,
  index: MemoryIndex,
  enabled: boolean,
): MemoryHistoryPreview {
  const { candidates, ...stats } = scan(store, index, enabled)
  return {
    ...stats,
    candidates: candidates.map(({ id, text, source, createdAt }) => ({
      id,
      text,
      source,
      createdAt,
    })),
  }
}

export function importHistory(
  store: Store,
  index: MemoryIndex,
  enabled: boolean,
  requestId: string,
  cmd: Extract<Command, { type: 'memory.import' | 'memory.skip' }>,
) {
  // Rescan synchronously. Nothing private is kept between the preview and
  // this command, and the client cannot supply its own text or provenance.
  if (store.revision !== cmd.revision)
    throw new AgentError('Your workspace changed. Review past chats again.', 409)
  const { candidates, more } = scan(store, index, enabled)
  const ids = new Set(cmd.ids)
  const selected = candidates.filter((item) => ids.has(item.id))
  const skip = cmd.type === 'memory.skip'
  if (
    selected.length !== cmd.ids.length ||
    (skip && (!more || selected.length !== candidates.length))
  )
    throw new AgentError('Check the selection and review past chats again.', 409)
  const facts = (skip ? [] : selected).map(
    ({ text, source, threadId, turnId, startRevision, key }): DomainEvent => ({
      type: 'memory.imported',
      memory: {
        id: randomUUID(),
        text,
        createdAt: Date.now(),
        learned: { source, threadId, turnId, startRevision, ...(key ? { key } : {}) },
      },
    }),
  )
  store.commit(
    requestId,
    {
      type: 'memory.history_reviewed',
      review: { id: 'history', through: candidates.at(-1)!.completed },
    },
    ...facts,
  )
  if (skip) return 'Batch skipped.'
  return selected.length === 1 ? 'Saved 1 memory.' : 'Saved ' + selected.length + ' memories.'
}
