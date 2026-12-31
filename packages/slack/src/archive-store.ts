import { closeSync, constants, fchmodSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type { z } from 'zod'
import type { slackArchiveQuery, SlackMessage, SlackRoom } from './personal.ts'

// Slack timestamps are identifiers. Keep every fractional digit, even when
// multiple messages in one channel have the same JavaScript millisecond.
export function order(ts: string) {
  const [seconds, fraction] = ts.split('.')
  return seconds!.padStart(12, '0') + '.' + fraction!.padEnd(9, '0')
}

export type ArchiveQuery = z.infer<typeof slackArchiveQuery>
export type ArchivePage = {
  items: { room: SlackRoom; message: SlackMessage }[]
  next?: { ts: string; channel: string }
}

export function archiveDatabase(directory: string, account: string) {
  const folder = join(directory, 'slack-personal')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const file = join(folder, Buffer.from(account).toString('base64url') + '.sqlite')
  const fd = openSync(file, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
  try {
    fchmodSync(fd, 0o600)
  } finally {
    closeSync(fd)
  }
  const db = new DatabaseSync(file, { timeout: 1500 })
  try {
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA secure_delete = ON;
      PRAGMA synchronous = FULL;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS sync (
        slot INTEGER PRIMARY KEY CHECK(slot=1), running INTEGER NOT NULL,
        updated INTEGER NOT NULL, listed INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS rooms (
        id TEXT PRIMARY KEY, room TEXT NOT NULL, seen INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS people (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, seen INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS jobs (
        kind TEXT NOT NULL, channel TEXT NOT NULL, thread TEXT NOT NULL,
        due INTEGER NOT NULL, page TEXT NOT NULL DEFAULT '{}', failures INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(kind, channel, thread)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS method_jobs ON jobs(kind, due);
      CREATE INDEX IF NOT EXISTS room_jobs ON jobs(channel);
      CREATE TABLE IF NOT EXISTS limits (
        method TEXT PRIMARY KEY, until_ms INTEGER NOT NULL, throttled INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY, channel TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
        ts TEXT NOT NULL, stamp TEXT NOT NULL, thread TEXT NOT NULL, sender TEXT NOT NULL,
        message TEXT NOT NULL, searchable TEXT NOT NULL, history_seen INTEGER NOT NULL, reply_seen INTEGER NOT NULL,
        UNIQUE(channel, ts)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS timeline ON messages(stamp, channel);
      CREATE INDEX IF NOT EXISTS room_timeline ON messages(channel, stamp);
      CREATE INDEX IF NOT EXISTS replies ON messages(channel, thread, stamp);
      CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5(searchable, content='messages',
        content_rowid='id', tokenize='trigram');
      INSERT INTO words(words,rank) VALUES('secure-delete',1);
      CREATE TRIGGER IF NOT EXISTS message_added AFTER INSERT ON messages BEGIN
        INSERT INTO words(rowid, searchable) VALUES(new.id, new.searchable);
      END;
      CREATE TRIGGER IF NOT EXISTS message_edited AFTER UPDATE OF searchable ON messages
      WHEN new.searchable <> old.searchable BEGIN
        INSERT INTO words(words, rowid, searchable) VALUES('delete', old.id, old.searchable);
        INSERT INTO words(rowid, searchable) VALUES(new.id, new.searchable);
      END;
      CREATE TRIGGER IF NOT EXISTS message_removed AFTER DELETE ON messages BEGIN
        INSERT INTO words(words, rowid, searchable) VALUES('delete', old.id, old.searchable);
      END;
      CREATE TRIGGER IF NOT EXISTS room_removed AFTER DELETE ON rooms BEGIN
        DELETE FROM jobs WHERE channel=old.id;
      END;
      COMMIT;
    `)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function transaction(db: DatabaseSync, change: () => void) {
  db.exec('BEGIN IMMEDIATE')
  try {
    change()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function storeMessages(
  db: DatabaseSync,
  channel: string,
  items: SlackMessage[],
  now: number,
  replies: boolean,
) {
  const put = db.prepare(`
    INSERT INTO messages(channel, ts, stamp, thread, sender, message, searchable, history_seen, reply_seen)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(channel, ts) DO UPDATE SET
      thread=excluded.thread, sender=excluded.sender, message=excluded.message,
      searchable=excluded.searchable,
      history_seen=coalesce(nullif(excluded.history_seen,0),messages.history_seen),
      reply_seen=coalesce(nullif(excluded.reply_seen,0),messages.reply_seen)
  `)
  for (const m of items) {
    const searchable = [
      m.text,
      m.senderId,
      m.senderLabel,
      ...m.attachments.map((a) => a.name),
    ].join('\n')
    put.run(
      channel,
      m.id,
      order(m.id),
      m.threadId,
      m.senderId,
      JSON.stringify(m),
      searchable,
      replies ? 0 : now,
      replies ? now : 0,
    )
  }
}

export function searchArchive(db: DatabaseSync, owner: string, query: ArchiveQuery): ArchivePage {
  const where: string[] = []
  const params: SQLInputValue[] = []
  if (query.channel) {
    where.push('m.channel = ?')
    params.push(query.channel)
  }
  if (query.thread) {
    where.push('m.thread = ?')
    params.push(query.thread)
  }
  const term = query.search.trim()
  if (term) {
    // A quoted phrase treats punctuation and FTS operators as literal input.
    // Trigrams do not index one- and two-character queries.
    if (Array.from(term).length >= 3) {
      where.push('m.id IN (SELECT rowid FROM words WHERE words MATCH ?)')
      params.push('"' + term.replaceAll('"', '""') + '"')
    } else {
      where.push('instr(lower(m.searchable),lower(?)) > 0')
      params.push(term)
    }
  }
  const direction = query.thread ? 'ASC' : 'DESC'
  if (query.before) {
    where.push('(m.stamp,m.channel) ' + (query.thread ? '>' : '<') + ' (?,?)')
    params.push(order(query.before.ts), query.before.channel)
  }
  const rows = db
    .prepare(`
    SELECT r.room, m.message, author.name AS author, peer.name AS peer
    FROM messages m JOIN rooms r ON r.id=m.channel
    LEFT JOIN people author ON author.id=m.sender
    LEFT JOIN people peer ON peer.id=json_extract(r.room,'$.name')
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY m.stamp ${direction}, m.channel ${direction} LIMIT 51
  `)
    .all(...params)
  const items = rows.slice(0, 50).map((row) => {
    const room: SlackRoom = JSON.parse(String(row.room))
    const message: SlackMessage = JSON.parse(String(row.message))
    if (room.type === 'dm') room.name = room.name === owner ? 'You' : String(row.peer ?? room.name)
    if (!message.senderLabel)
      message.senderLabel = message.senderId === owner ? 'You' : String(row.author ?? '')
    return { room, message }
  })
  const last = items.at(-1)
  return {
    items,
    ...(rows.length > items.length &&
      last && { next: { ts: last.message.id, channel: last.room.id } }),
  }
}
