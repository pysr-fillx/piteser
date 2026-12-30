import { closeSync, constants, fchmodSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import type { Append } from '@piteser/core'

export class EventStore {
  private readonly db: DatabaseSync
  private readonly insert: StatementSync
  private readonly now: () => number

  constructor(directory: string, now: () => number = () => Date.now()) {
    this.now = now
    const file = directory === ':memory:' ? directory : join(directory, 'events.sqlite')
    if (directory !== ':memory:') {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      // Set permissions before SQLite creates the journal or writes any content.
      const fd = openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600)
      try {
        fchmodSync(fd, 0o600)
      } finally {
        closeSync(fd)
      }
    }
    this.db = new DatabaseSync(file)
    try {
      this.db.exec(`
        PRAGMA busy_timeout = 1000;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS events (
          seq INTEGER PRIMARY KEY,
          source TEXT NOT NULL,
          account_id TEXT NOT NULL,
          event_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          channel_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          sender_id TEXT NOT NULL,
          sender_kind TEXT NOT NULL,
          occurred_at INTEGER,
          received_at INTEGER NOT NULL,
          text TEXT NOT NULL,
          attachments TEXT NOT NULL CHECK (json_valid(attachments)),
          UNIQUE(source, account_id, event_id)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS source_receipts ON events(source, received_at);
        CREATE INDEX IF NOT EXISTS all_receipts ON events(received_at);
        CREATE INDEX IF NOT EXISTS conversation_receipts
          ON events(source, account_id, channel_id, thread_id, received_at);
        CREATE TABLE IF NOT EXISTS timers (
          id TEXT PRIMARY KEY,
          text TEXT NOT NULL,
          due_at INTEGER NOT NULL
        ) STRICT;
      `)
      this.insert = this.db.prepare(`
        INSERT INTO events (
          source, account_id, event_id, kind, channel_id, thread_id, message_id,
          sender_id, sender_kind, occurred_at, received_at, text, attachments
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source, account_id, event_id) DO NOTHING
      `)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  readonly append: Append = (event) => {
    const result = this.insert.run(
      event.source,
      event.accountId,
      event.eventId,
      event.kind,
      event.channelId,
      event.threadId,
      event.messageId,
      event.senderId,
      event.senderKind,
      event.occurredAt,
      this.now(),
      event.text,
      JSON.stringify(event.attachments),
    )
    return result.changes === 1 ? 'stored' : 'duplicate'
  }

  appendLocal(source: 'manual' | 'timer', id: string, text: string, occurredAt = this.now()) {
    return this.append({
      source,
      accountId: 'local',
      eventId: id,
      kind: source,
      channelId: source,
      threadId: id,
      messageId: id,
      senderId: source === 'manual' ? 'owner' : 'timer',
      senderKind: source === 'manual' ? 'owner' : 'system',
      occurredAt,
      text,
      attachments: [],
    })
  }

  schedule(id: string, text: string, delaySeconds: number) {
    // Retrying a lost response must never reset the countdown or refire a timer.
    this.db
      .prepare(`
      INSERT INTO timers(id, text, due_at)
      SELECT ?, ?, ? WHERE NOT EXISTS (
        SELECT 1 FROM events WHERE source = 'timer' AND account_id = 'local' AND event_id = ?
      ) ON CONFLICT(id) DO NOTHING
    `)
      .run(id, text, this.now() + delaySeconds * 1000, id)
  }

  cancelTimer(id: string) {
    this.db.prepare('DELETE FROM timers WHERE id = ?').run(id)
  }

  fireDueTimers() {
    // A due timer becomes an event in the same commit that removes it from the queue.
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const now = this.now()
      const rows = this.db
        .prepare('SELECT * FROM timers WHERE due_at <= ? ORDER BY due_at, id')
        .all(now)
      for (const row of rows)
        this.appendLocal('timer', String(row.id), String(row.text), Number(row.due_at))
      this.db.prepare('DELETE FROM timers WHERE due_at <= ?').run(now)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  close() {
    this.db.close()
  }
}
