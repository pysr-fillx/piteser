import { statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import {
  awsFeed,
  isPhoto,
  notionFeed,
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
  // The web reader can open a journal last written by an older listener.
  const profiles = hasTable(db, 'profiles')
  const columns = new Set(
    db
      .prepare('PRAGMA table_info(events)')
      .all()
      .map((column) => column.name),
  )
  const details = columns.has('details')
  const activity = query.source === 'github' || query.source === 'aws' || query.source === 'notion'
  const where = [
    // Private Work references are never bot deliveries or global feed rows.
    "NOT (source='telegram' AND account_id='personal')",
    activity ? 'coalesce(occurred_at, received_at) BETWEEN ? AND ?' : 'received_at BETWEEN ? AND ?',
  ]
  const params: (string | number)[] = [start, end]
  if (query.source !== 'all') {
    where.push('source = ?')
    params.push(query.source)
  }
  if (query.target) {
    where.push('account_id = ? AND channel_id = ?')
    params.push(...query.target.split('@'))
  }
  if (query.repo) {
    where.push('channel_id = ? COLLATE NOCASE')
    params.push(query.repo)
  }
  if (query.root) {
    where.push('channel_id = ?')
    params.push(query.root)
  }
  if (query.kind === 'files') where.push('json_array_length(attachments) > 0')
  else if (query.kind !== 'all') {
    where.push('kind = ?')
    params.push(query.kind)
  }
  const search = query.q.trim()
  if (search) {
    const matches = (column: string) => {
      params.push(search)
      return `instr(lower(${column}), lower(?))`
    }
    const fields = [matches('text'), matches('sender_id'), matches('channel_id')]
    if (details && (activity || query.source === 'all'))
      fields.push(
        `(source IN ('github','aws','notion') AND (${matches('details')} OR ${matches('thread_id')} OR ${matches('account_id')}))`,
      )
    if (columns.has('sender_label')) fields.push(matches('sender_label'))
    if (profiles)
      fields.push(`EXISTS (
        SELECT 1 FROM profiles p WHERE p.source = events.source AND p.account_id = events.account_id
          AND p.user_id = events.sender_id
          AND (${matches('p.name')} OR ${matches("'@' || p.username")})
      )`)
    fields.push(
      `EXISTS (SELECT 1 FROM json_each(attachments) WHERE ${matches("value ->> 'name'")})`,
    )
    where.push('(' + fields.join(' OR ') + ')')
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
  let extra = columns.has('entities') ? ', entities' : ''
  if (columns.has('sender_label')) extra += ', sender_label AS senderLabel'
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
      if (collapseThreads) extra += ', ranked.replyCount'
    }
  }
  // Chat history follows the platform timestamp, even for delayed deliveries.
  const time =
    activity || (query.room && query.group === 'conversation')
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
           text, attachments ${details ? ', details' : ''} ${extra}
    FROM ${from} WHERE ${where.join(' AND ')} ORDER BY ${time} DESC, seq DESC LIMIT ?
  `)
    .all(...params, limit + 1)
  const messages = projectReceipts(db, rows.slice(0, limit))
  const repositories =
    query.source === 'github' && !query.before && details
      ? db
          .prepare(`
        SELECT channel_id FROM checkpoints WHERE source='github'
        UNION SELECT channel_id FROM events WHERE source='github'
        ORDER BY channel_id COLLATE NOCASE
      `)
          .all()
          .map((row) => String(row.channel_id))
      : undefined
  const awsFeeds =
    query.source === 'aws' && !query.before && details
      ? db
          .prepare(`
        SELECT account_id, channel_id, stream, value FROM checkpoints
        WHERE source = 'aws' ORDER BY account_id, channel_id, stream
      `)
          .all()
          .map((row) => {
            const [profile, stream] = String(row.stream).split('/')
            return awsFeed.parse({
              ...JSON.parse(String(row.value)),
              target: row.account_id + '@' + row.channel_id,
              profile,
              stream,
            })
          })
      : undefined
  const notionTargets =
    query.source === 'notion' && !query.before && hasTable(db, 'checkpoints')
      ? db
          .prepare(`
          SELECT channel_id, value, max(value ->> 'checked') FROM checkpoints
          WHERE source='notion' AND stream='target'
          GROUP BY channel_id ORDER BY value ->> 'name' COLLATE NOCASE, channel_id
        `)
          .all()
          .map((row) => notionFeed.parse({ ...JSON.parse(String(row.value)), id: row.channel_id }))
      : undefined
  return {
    messages,
    totals,
    repositories,
    awsFeeds,
    notionTargets,
    next: rows.length > limit ? messages.at(-1)!.seq : null,
  }
}

export function projectReceipts(db: DatabaseSync, rows: Record<string, SQLOutputValue>[]) {
  const profiles = hasTable(db, 'profiles')
  // Only expose profiles referenced by this receipt, scoped to its installation.
  const lookup =
    profiles &&
    db.prepare(`
    SELECT user_id AS id, name, username FROM profiles
    WHERE source = ? AND account_id = ? AND user_id IN (SELECT value FROM json_each(?))
  `)
  return rows.map((row) => {
    const ids = [row.senderId]
    if (row.source === 'telegram') ids.push(row.accountId)
    if (row.source === 'slack')
      for (const tag of String(row.text).matchAll(/<@([UW][A-Z0-9]+)(?:\|[^<>]*)?>/g))
        ids.push(tag[1])
    const people =
      (row.source === 'slack' || row.source === 'telegram') &&
      lookup &&
      lookup.all(String(row.source), String(row.accountId), JSON.stringify(ids))
    return receipt.parse({
      ...row,
      github: row.source === 'github' && row.details ? JSON.parse(String(row.details)) : undefined,
      aws: row.source === 'aws' && row.details ? JSON.parse(String(row.details)) : undefined,
      notion: row.source === 'notion' && row.details ? JSON.parse(String(row.details)) : undefined,
      senderLabel: row.senderLabel ?? undefined,
      entities: row.entities ? JSON.parse(String(row.entities)) : undefined,
      ...(people &&
        people.length && {
          profiles: people.map(({ id, name, username }) => ({
            id,
            ...(name && { name }),
            ...(username && { username }),
          })),
        }),
      attachments: JSON.parse(String(row.attachments)),
    })
  })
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

export function hasTable(db: DatabaseSync, name: string) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name))
}

export function hasTimers(db: DatabaseSync) {
  return hasTable(db, 'timers')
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
