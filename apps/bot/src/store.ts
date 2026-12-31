import { closeSync, constants, fchmodSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import type { Append, Checkpoints, InboundEvent, Source } from '@piteser/core'
import { awsDetails } from '@piteser/core/aws'
import { githubDetails } from '@piteser/core/github'
import { notionDetails } from '@piteser/core/notion'
import type { WorkCommand } from '@piteser/core/work'
import type { RequestCommand } from '@piteser/core/request'
import type { DiscussionCommand, DiscussionResponse } from '@piteser/core/discussion'
import type { WorkSignal } from '@piteser/telegram/personal'
import type {
  DecisionModels,
  WorkAgentId,
  ParticipationCommand,
  AgentDecision,
} from '@piteser/core/participation'
import { claimDecision, finishDecision, type DecisionJob } from './participation.ts'
import { claimDiscussion, finishDiscussion, type DiscussionJob } from './discussion.ts'
import {
  commitPersonal,
  commitRequest,
  commitWork,
  commitParticipation,
  commitDiscussion,
  getWork,
} from './work.ts'
import { upgradeRequests } from './requests.ts'

export class EventStore {
  private readonly db: DatabaseSync
  private readonly insert: StatementSync
  private readonly profile: StatementSync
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
        BEGIN IMMEDIATE;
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
          sender_label TEXT,
          occurred_at INTEGER,
          received_at INTEGER NOT NULL,
          text TEXT NOT NULL,
          attachments TEXT NOT NULL CHECK (json_valid(attachments)),
          entities TEXT CHECK (entities IS NULL OR json_valid(entities)),
          raw TEXT CHECK (raw IS NULL OR json_valid(raw)),
          details TEXT CHECK (details IS NULL OR json_valid(details)),
          UNIQUE(source, account_id, event_id)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS source_receipts ON events(source, received_at);
        CREATE INDEX IF NOT EXISTS all_receipts ON events(received_at);
        CREATE INDEX IF NOT EXISTS conversation_receipts
          ON events(source, account_id, channel_id, thread_id, received_at);
        CREATE TABLE IF NOT EXISTS profiles (
          source TEXT NOT NULL,
          account_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT,
          username TEXT,
          PRIMARY KEY (source, account_id, user_id)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS github_activity
          ON events(coalesce(occurred_at, received_at), seq) WHERE source = 'github';
        CREATE INDEX IF NOT EXISTS github_repositories
          ON events(channel_id) WHERE source = 'github';
        CREATE INDEX IF NOT EXISTS aws_activity
          ON events(coalesce(occurred_at, received_at), seq) WHERE source = 'aws';
        CREATE INDEX IF NOT EXISTS notion_activity
          ON events(coalesce(occurred_at, received_at), seq) WHERE source = 'notion';
        CREATE TABLE IF NOT EXISTS checkpoints (
          source TEXT NOT NULL,
          account_id TEXT NOT NULL,
          channel_id TEXT NOT NULL,
          stream TEXT NOT NULL,
          value TEXT NOT NULL CHECK (json_valid(value)),
          PRIMARY KEY(source, account_id, channel_id, stream)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS timers (
          id TEXT PRIMARY KEY,
          text TEXT NOT NULL,
          due_at INTEGER NOT NULL
        ) STRICT;
      `)
      // The listener and local timer writer may open an older journal together.
      const columns = this.db.prepare('PRAGMA table_info(events)').all()
      if (!columns.some((column) => column.name === 'sender_label'))
        this.db.exec('ALTER TABLE events ADD COLUMN sender_label TEXT')
      for (const name of ['entities', 'raw', 'details']) {
        if (!columns.some((column) => column.name === name))
          this.db.exec(
            `ALTER TABLE events ADD COLUMN ${name} TEXT CHECK (${name} IS NULL OR json_valid(${name}))`,
          )
      }
      // Only standalone entries submitted by a paired user opt into intake.
      // Work's synthetic manual receipts and legacy timers stay passive.
      for (const table of ['events', 'timers']) {
        if (
          !this.db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name='user_input'").get(table)
        )
          this.db.exec('ALTER TABLE ' + table + ' ADD COLUMN user_input INTEGER NOT NULL DEFAULT 0')
      }
      upgradeRequests(this.db)
      this.db.exec('COMMIT')
      this.insert = this.db.prepare(`
        INSERT INTO events (
          source, account_id, event_id, kind, channel_id, thread_id, message_id,
          sender_id, sender_kind, sender_label, occurred_at, received_at, text, attachments, entities, raw, details, user_input
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source, account_id, event_id) DO NOTHING
      `)
      this.profile = this.db.prepare(`
        INSERT INTO profiles (source, account_id, user_id, name, username) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(source, account_id, user_id) DO UPDATE SET
          name = excluded.name, username = excluded.username
        WHERE name IS NOT excluded.name OR username IS NOT excluded.username
      `)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  readonly append: Append = (event) => {
    if (!event.profiles?.length)
      return this.insertEvent(event).changes === 1 ? 'stored' : 'duplicate'

    // Update names in the same commit. A replay cannot roll a username back.
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = this.insertEvent(event)
      if (result.changes === 1) {
        for (const user of event.profiles)
          this.profile.run(
            event.source,
            event.accountId,
            user.id,
            user.name ?? null,
            user.username ?? null,
          )
      }
      this.db.exec('COMMIT')
      return result.changes === 1 ? 'stored' : 'duplicate'
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private insertEvent(event: InboundEvent, userInput = false) {
    return this.insert.run(
      event.source,
      event.accountId,
      event.eventId,
      event.kind,
      event.channelId,
      event.threadId,
      event.messageId,
      event.senderId,
      event.senderKind,
      event.senderLabel ?? null,
      event.occurredAt,
      this.now(),
      event.text,
      JSON.stringify(event.attachments),
      event.entities?.length ? JSON.stringify(event.entities) : null,
      (event.source === 'slack' || event.source === 'telegram') && event.raw
        ? JSON.stringify(event.raw)
        : null,
      event.source === 'github'
        ? JSON.stringify(githubDetails.parse(event.github))
        : event.source === 'aws'
          ? JSON.stringify(awsDetails.parse(event.aws))
          : event.source === 'notion'
            ? JSON.stringify(notionDetails.parse(event.notion))
            : null,
      Number(userInput),
    )
  }

  checkpoints(source: Source): Checkpoints {
    const read = this.db.prepare(`
      SELECT value FROM checkpoints WHERE source = ? AND account_id = ? AND channel_id = ? AND stream = ?
    `)
    const write = this.db.prepare(`
      INSERT INTO checkpoints (source, account_id, channel_id, stream, value) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(source, account_id, channel_id, stream) DO UPDATE SET value = excluded.value
    `)
    return {
      read(account, channel, stream) {
        const row = read.get(source, account, channel, stream)
        return row && JSON.parse(String(row.value))
      },
      write(account, channel, stream, value) {
        write.run(source, account, channel, stream, JSON.stringify(value))
      },
    }
  }

  appendLocal(
    source: 'manual' | 'timer',
    id: string,
    text: string,
    occurredAt = this.now(),
    userInput = false,
  ) {
    return this.insertEvent(
      {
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
      },
      userInput,
    ).changes === 1
      ? ('stored' as const)
      : ('duplicate' as const)
  }

  personalWork(signal: WorkSignal) {
    return commitPersonal(this.db, signal, this.now(), this.append)
  }

  saveWork(command: WorkCommand, models: DecisionModels = {}, discuss = false) {
    const now = this.now()
    return commitWork(
      this.db,
      command,
      now,
      (id, text) => this.appendLocal('manual', id, text, now),
      models,
      discuss,
    )
  }

  saveRequest(command: RequestCommand, models: DecisionModels = {}, discuss = false) {
    const now = this.now()
    return commitRequest(
      this.db,
      command,
      now,
      (id, text) => this.appendLocal('manual', id, text, now),
      models,
      discuss,
    )
  }

  saveParticipation(command: ParticipationCommand, models: DecisionModels = {}, discuss = false) {
    return commitParticipation(this.db, command, this.now(), models, discuss)
  }

  claimDecision(agentId: WorkAgentId) {
    return claimDecision(this.db, this.now(), agentId, getWork)
  }

  finishDecision(job: DecisionJob, result?: AgentDecision) {
    return finishDecision(this.db, job, result, this.now())
  }

  saveDiscussion(command: DiscussionCommand, models: DecisionModels = {}, enabled = false) {
    return commitDiscussion(this.db, command, this.now(), models, enabled)
  }

  claimDiscussion(models: DecisionModels) {
    return claimDiscussion(this.db, this.now(), models, getWork)
  }

  finishDiscussion(job: DiscussionJob, result?: DiscussionResponse) {
    return finishDiscussion(this.db, job, result, this.now())
  }

  schedule(id: string, text: string, delaySeconds: number, userInput = false) {
    // Retrying a lost response must never reset the countdown or refire a timer.
    this.db
      .prepare(`
      INSERT INTO timers(id, text, due_at, user_input)
      SELECT ?, ?, ?, ? WHERE NOT EXISTS (
        SELECT 1 FROM events WHERE source = 'timer' AND account_id = 'local' AND event_id = ?
      ) ON CONFLICT(id) DO NOTHING
    `)
      .run(id, text, this.now() + delaySeconds * 1000, Number(userInput), id)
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
        this.appendLocal(
          'timer',
          String(row.id),
          String(row.text),
          Number(row.due_at),
          Boolean(row.user_input),
        )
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
