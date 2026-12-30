import { closeSync, constants, fchmodSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import type { Append } from '@piteser/core'

export class EventStore {
  private readonly db: DatabaseSync
  private readonly insert: StatementSync

  constructor(directory: string) {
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
      Date.now(),
      event.text,
      JSON.stringify(event.attachments),
    )
    return result.changes === 1 ? 'stored' : 'duplicate'
  }

  close() {
    this.db.close()
  }
}
