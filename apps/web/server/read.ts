import { statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  isPhoto,
  periods,
  receipt,
  scheduled,
  snapshot,
  type Snapshot,
  type RequestParams,
} from '../contract.ts'

const byContent = {
  messages: 'json_array_length(attachments) = 0',
  photos: `EXISTS (SELECT 1 FROM json_each(attachments)
    WHERE is_photo(value ->> 'type', value ->> 'name'))`,
  documents: `EXISTS (SELECT 1 FROM json_each(attachments)
    WHERE NOT is_photo(value ->> 'type', value ->> 'name'))`,
}

function messages(db: DatabaseSync, query: RequestParams, start: number, end: number) {
  const where = ['received_at BETWEEN ? AND ?']
  const params: (string | number)[] = [start, end]
  if (query.source !== 'all') {
    where.push('source = ?')
    params.push(query.source)
  }
  if (query.kind === 'files') where.push('json_array_length(attachments) > 0')
  else if (query.kind !== 'all') {
    where.push('kind = ?')
    params.push(query.kind)
  }
  if (query.q.trim()) {
    where.push(`(instr(lower(text), lower(?)) OR instr(lower(sender_id), lower(?))
      OR instr(lower(channel_id), lower(?)) OR EXISTS
        (SELECT 1 FROM json_each(attachments) WHERE instr(lower(value ->> 'name'), lower(?))))`)
    params.push(...Array<string>(4).fill(query.q.trim()))
  }
  // Slack channels and DMs share a timeline. Each Telegram topic has its own.
  const keys =
    query.source === 'telegram' ? 'account_id, channel_id, thread_id' : 'account_id, channel_id'
  if (query.room) {
    where.push(`(${keys}) = (SELECT ${keys} FROM events WHERE seq = ? AND source = ?)`)
    params.push(query.room, query.source)
  }
  let totals: Snapshot['totals']
  if (query.group === 'content') {
    db.function('is_photo', { deterministic: true }, (type, name) =>
      Number(isPhoto(String(type ?? ''), String(name ?? ''))),
    )
    // A mixed upload belongs in both file categories but only once in All.
    if (!query.before) {
      const counts = db
        .prepare(`
        SELECT count(*) AS "all", count(*) FILTER (WHERE ${byContent.messages}) AS messages,
               count(*) FILTER (WHERE ${byContent.photos}) AS photos,
               count(*) FILTER (WHERE ${byContent.documents}) AS documents
        FROM events WHERE ${where.join(' AND ')}
      `)
        .get(...params)
      totals = snapshot.shape.totals.parse(counts)
    }
    if (query.content && query.content !== 'all') where.push(byContent[query.content])
  }
  let from = 'events'
  let extra = ''
  if (query.group === 'conversation') {
    if (query.thread) {
      where.push('thread_id = ?')
      params.push(query.thread)
    }
    const collapseThreads = query.source === 'slack' && query.room && !query.thread
    if (!query.room || collapseThreads) {
      // Rank the complete filtered set before paging. In a Slack channel prefer
      // the captured parent, or the latest captured reply if the parent is absent.
      const partition = collapseThreads ? 'thread_id' : keys
      const order = collapseThreads ? '(message_id = thread_id) DESC, ' : ''
      const replies = collapseThreads
        ? ', count(*) FILTER (WHERE message_id != thread_id) OVER (PARTITION BY thread_id) AS replyCount'
        : ''
      from = `(SELECT seq, row_number() OVER (
          PARTITION BY ${partition} ORDER BY ${order}received_at DESC, seq DESC
        ) AS position ${replies}
        FROM events WHERE ${where.join(' AND ')}
      ) ranked JOIN events USING (seq)`
      where.splice(0, where.length, 'ranked.position = 1')
      if (collapseThreads) extra = ', ranked.replyCount'
    }
  }
  // Chat history follows the platform timestamp, even for delayed deliveries.
  const time =
    query.room && query.group === 'conversation'
      ? 'coalesce(occurred_at, received_at)'
      : 'received_at'
  if (query.before !== undefined) {
    where.push(`(${time}, seq) < (SELECT ${time}, seq FROM events WHERE seq = ?)`)
    params.push(query.before)
  }
  const limit = 30
  const rows = db
    .prepare(`
    SELECT seq, source, kind, account_id AS accountId, event_id AS eventId, channel_id AS channelId,
           thread_id AS threadId, message_id AS messageId, sender_id AS senderId,
           sender_kind AS senderKind, occurred_at AS occurredAt, received_at AS receivedAt,
           text, attachments ${extra}
    FROM ${from} WHERE ${where.join(' AND ')} ORDER BY ${time} DESC, seq DESC LIMIT ?
  `)
    .all(...params, limit + 1)
  // Parse the allowlist before crossing into the browser, including JSON fields.
  const messages = rows
    .slice(0, limit)
    .map((row) => receipt.parse({ ...row, attachments: JSON.parse(String(row.attachments)) }))
  return { messages, totals, next: rows.length > limit ? messages.at(-1)!.seq : null }
}

// Reopen on refresh to handle the listener creating its first database.
export function readJournal<T>(directory: string, read: (db: DatabaseSync) => T) {
  const file = join(directory, 'events.sqlite')
  if (!statSync(file, { throwIfNoEntry: false })) return
  const db = new DatabaseSync(file, { readOnly: true, timeout: 1000 })
  try {
    return read(db)
  } finally {
    db.close()
  }
}

export function hasTimers(db: DatabaseSync) {
  // Older ingestion-only journals may not have a timer queue.
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='timers'").get(),
  )
}

export function readEvents(
  directory: string,
  query: RequestParams,
  sample: Snapshot['sample'],
): Snapshot {
  const now = Date.now()
  const start = query.range ? now - periods[query.range].minutes * 60_000 : 0
  return (
    readJournal(directory, (db) => {
      db.exec('BEGIN')
      const timers =
        query.source === 'timer' && !query.before && hasTimers(db)
          ? db
              .prepare('SELECT id, text, due_at AS dueAt FROM timers ORDER BY due_at, id')
              .all()
              .map((row) => scheduled.parse(row))
          : []
      const page = messages(db, query, start, now)
      db.exec('COMMIT')
      return { ready: true, sample, now, timers, ...page }
    }) ?? { ready: false, sample, now, timers: [], messages: [], next: null }
  )
}
