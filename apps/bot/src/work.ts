import { randomUUID } from 'node:crypto'
import type { Append } from '@piteser/core'
import type { WorkSignal, WorkResult } from '@piteser/telegram/personal'
import type { DatabaseSync } from 'node:sqlite'
import {
  canTransition,
  closed,
  work,
  workCommand,
  workState,
  type Work,
  type WorkCommand,
} from '@piteser/core/work'
import {
  participationCommand,
  type ParticipationCommand,
  type DecisionModels,
} from '@piteser/core/participation'
import { installParticipation, reviewWork, changeParticipation } from './participation.ts'
import { discussionCommand, type DiscussionCommand } from '@piteser/core/discussion'
import { installDiscussion, scheduleDiscussion, changeDiscussion } from './discussion.ts'
import { requestCommand, type RequestCommand } from '@piteser/core/request'
import {
  changeRequest,
  createRequest,
  getRequest,
  installRequests,
  MissingReference,
  receiptFor,
  recordReply,
  WorkConflict,
} from './requests.ts'

// Only explicit commands install Work. The listener can operate with a journal
// containing receipts alone, with no implicit creation or backfill.
function install(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS work (
      id INTEGER PRIMARY KEY,
      version INTEGER NOT NULL,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      definition TEXT NOT NULL CHECK(json_valid(definition)),
      state TEXT NOT NULL CHECK(json_valid(state))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS work_recent ON work(updatedAt, id);
    CREATE TABLE IF NOT EXISTS work_sources (
      id INTEGER PRIMARY KEY,
      workId INTEGER NOT NULL REFERENCES work(id),
      source TEXT NOT NULL, accountId TEXT NOT NULL, eventId TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('context','evidence')),
      linkedAt INTEGER NOT NULL, removedAt INTEGER,
      FOREIGN KEY(source, accountId, eventId) REFERENCES events(source, account_id, event_id)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS work_active_source
      ON work_sources(workId, source, accountId, eventId) WHERE removedAt IS NULL AND role!='request';
    CREATE INDEX IF NOT EXISTS work_origin ON work_sources(source, accountId, eventId);
    CREATE TABLE IF NOT EXISTS work_history (
      workId INTEGER NOT NULL REFERENCES work(id),
      version INTEGER NOT NULL,
      at INTEGER NOT NULL,
      commandId TEXT NOT NULL UNIQUE,
      command TEXT NOT NULL CHECK(json_valid(command)),
      note TEXT NOT NULL,
      PRIMARY KEY(workId, version)
    ) STRICT;
  `)
  installRequests(db)
  installParticipation(db)
  installDiscussion(db)
}

export function getWork(db: DatabaseSync, id: number) {
  const row = db.prepare('SELECT * FROM work WHERE id=?').get(id)
  if (!row) throw new MissingReference()
  return work.parse({
    ...row,
    definition: JSON.parse(String(row.definition)),
    state: JSON.parse(String(row.state)),
  })
}

function logWork(
  db: DatabaseSync,
  id: number,
  at: number,
  commandId: string,
  command: string,
  note: string,
  models: DecisionModels | null,
  discuss = false,
) {
  const result = db
    .prepare('UPDATE work SET version=version+1,updatedAt=? WHERE id=? RETURNING version')
    .get(at, id)
  if (!result) throw new MissingReference()
  db.prepare(
    'INSERT INTO work_history(workId,version,at,commandId,command,note) VALUES(?,?,?,?,?,?)',
  ).run(id, Number(result.version), at, commandId, command, note)
  // A private chat update or a blocked Run invalidates stale reviews
  // without sending Work to the provider again.
  const item = getWork(db, id)
  if (models === null) {
    db.prepare(`UPDATE agent_decisions SET action='superseded',reason='A newer change replaced this review.'
      WHERE workId=? AND action='pending'`).run(id)
  } else reviewWork(db, item, at, note, models)
  scheduleDiscussion(db, item, models, discuss)
}

function update(
  db: DatabaseSync,
  cmd: Exclude<WorkCommand, { action: 'create' | 'fromRequest' }>,
  at: number,
) {
  const item = getWork(db, cmd.id)
  if (item.version !== cmd.version)
    throw new WorkConflict('This item changed. Refresh before saving again.')
  switch (cmd.action) {
    case 'edit':
      if (closed(item.state.status)) throw new WorkConflict('Reopen the item before editing it.')
      db.prepare('UPDATE work SET definition=? WHERE id=?').run(
        JSON.stringify(cmd.definition),
        cmd.id,
      )
      return 'Edited work details'
    case 'transition':
      if (!canTransition(item.state.status, cmd.state.status))
        throw new WorkConflict('Invalid status change.')
      db.prepare('UPDATE work SET state=? WHERE id=?').run(JSON.stringify(cmd.state), cmd.id)
      return closed(item.state.status) ? 'Reopened work' : 'Changed status to ' + cmd.state.status
    case 'link': {
      if (cmd.link.role === 'request') {
        const requestId = createRequest(db, cmd.origin, cmd.id, cmd.link, at)
        return 'Accepted request R-' + requestId
      }
      const { source, accountId, eventId } = cmd.origin
      const { seq } = receiptFor(db, cmd.origin)
      const linked = db
        .prepare(`INSERT INTO work_sources(workId,source,accountId,eventId,role,linkedAt)
        VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
        .run(cmd.id, source, accountId, eventId, cmd.link.role, at)
      if (!linked.changes) throw new WorkConflict('That event is already linked.')
      return 'Linked ' + source + ' event #' + seq + ' as ' + cmd.link.role
    }
    case 'unlink': {
      const link = db
        .prepare(`UPDATE work_sources SET removedAt=? WHERE id=? AND workId=?
        AND removedAt IS NULL AND role!='request' RETURNING source,eventId`)
        .get(at, cmd.linkId, cmd.id)
      if (!link) throw new MissingReference()
      return 'Unlinked ' + String(link.source) + ' event ' + String(link.eventId)
    }
    case 'request': {
      // Older clients have only the Work revision. Request changes made while
      // assigned also revise that work so a stale client cannot overwrite them.
      const request = getRequest(db, cmd.requestId)
      if (request.workId !== cmd.id)
        throw new WorkConflict('The request is no longer assigned here.')
      changeRequest(db, request, { status: cmd.status }, at)
      return 'Request R-' + cmd.requestId + ' marked ' + cmd.status
    }
  }
}

// Called inside the same write transaction as the final Run result. Use
// ordinary Work transitions so history, membership and revision checks agree.
export function recordRunOutcome(
  db: DatabaseSync,
  item: Work,
  runId: number,
  at: number,
  models: DecisionModels,
  summary: string,
  evidence?: string[],
) {
  // A join may predate discussions. A startup Run can be the first write
  // to that journal since it was upgraded.
  install(db)
  const state = evidence
    ? {
        status: 'completed',
        summary,
        evidence:
          'Run #' + runId + '\n' + evidence.map((proof, i) => i + 1 + '. ' + proof).join('\n'),
      }
    : { status: 'waiting', reason: 'Run #' + runId + ' · ' + summary.slice(0, 950) }
  const cmd = {
    commandId: randomUUID(),
    action: 'transition' as const,
    id: item.id,
    version: item.version,
    state: workState.parse(state),
  }
  const note = update(db, cmd, at)
  logWork(
    db,
    item.id,
    at,
    cmd.commandId,
    JSON.stringify(cmd),
    note + ' by Run #' + runId,
    evidence ? models : null,
  )
}

type AppendManual = (id: string, text: string) => 'stored' | 'duplicate'
function manual(append: AppendManual, commandId: string, text: string) {
  if (append(commandId, text) !== 'stored') throw new WorkConflict('Manual entry already exists.')
  return { source: 'manual' as const, accountId: 'local', eventId: commandId }
}

function saveWork(
  db: DatabaseSync,
  cmd: WorkCommand,
  at: number,
  append: AppendManual,
  models: DecisionModels | null,
  discuss = false,
) {
  let id: number
  let note: string
  if (cmd.action === 'create' || cmd.action === 'fromRequest') {
    id = Number(
      db
        .prepare(`INSERT INTO work(version,createdAt,updatedAt,definition,state)
      VALUES(0,?,?,?,'{"status":"open"}')`)
        .run(at, at, JSON.stringify(cmd.definition)).lastInsertRowid,
    )
    if (cmd.action === 'create') {
      const origin = cmd.origin ?? manual(append, cmd.commandId, cmd.request)
      const requestId = createRequest(
        db,
        origin,
        id,
        { description: cmd.request, expectedResponse: cmd.expectedResponse },
        at,
      )
      note = 'Created from ' + origin.source + ' request R-' + requestId
    } else {
      const existing = getRequest(db, cmd.requestId, cmd.requestVersion)
      if (existing.workId !== null)
        throw new WorkConflict('Unassign the request before creating work from it.')
      changeRequest(db, existing, { workId: id }, at)
      note = 'Created from request R-' + cmd.requestId
    }
  } else {
    id = cmd.id
    note = update(db, cmd, at)
  }
  logWork(db, id, at, cmd.commandId, JSON.stringify(cmd), note, models, discuss)
  return id
}

function saveRequest(
  db: DatabaseSync,
  cmd: RequestCommand,
  at: number,
  append: AppendManual,
  models: DecisionModels,
  discuss: boolean,
) {
  if (cmd.action === 'create') {
    const origin = cmd.origin ?? manual(append, cmd.commandId, cmd.description)
    return createRequest(db, origin, null, cmd, at, cmd)
  }
  const previous = getRequest(db, cmd.id, cmd.version)
  const note = changeRequest(
    db,
    previous,
    cmd.action === 'edit'
      ? { description: cmd.description, expectedResponse: cmd.expectedResponse }
      : cmd.action === 'transition'
        ? { status: cmd.status }
        : { workId: cmd.workId },
    at,
    cmd,
  )
  const affected = new Set([previous.workId])
  if (cmd.action === 'assign') affected.add(cmd.workId)
  // A move is one command with one request revision and an entry in both
  // Work histories. Snapshot the description so future edits cannot rewrite it.
  for (const workId of affected) {
    if (workId === null) continue
    logWork(
      db,
      workId,
      at,
      cmd.commandId + ':' + workId,
      JSON.stringify({
        requestId: cmd.id,
        description: cmd.action === 'edit' ? cmd.description : previous.description,
      }),
      'R-' + cmd.id + ' · ' + note,
      models,
      discuss,
    )
  }
  return cmd.id
}

// All command families share a namespace, even in journals where some of
// their tables have never been installed.
export function priorCommand(db: DatabaseSync, cmd: { commandId: string }) {
  const sources = {
    work_history: 'workId',
    request_history: 'requestId',
    agent_decisions: 'workId',
    discussion_commands: 'workId',
    work_run_commands: 'workId',
  }
  const installed = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
  for (const [table, column] of Object.entries(sources)) {
    if (!installed.get(table)) continue
    const prior = db
      .prepare(`SELECT ${column} AS id,command FROM ${table} WHERE commandId=?`)
      .get(cmd.commandId)
    if (!prior) continue
    if (prior.command !== JSON.stringify(cmd))
      throw new WorkConflict('That action ID was already used.')
    return Number(prior.id)
  }
}

function commit(db: DatabaseSync, cmd: { commandId: string }, apply: () => number) {
  // Intake records the decision and its command in one transaction.
  if (db.isTransaction) {
    install(db)
    return priorCommand(db, cmd) ?? apply()
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    install(db)
    const id = priorCommand(db, cmd) ?? apply()
    db.exec('COMMIT')
    return id
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function commitWork(
  db: DatabaseSync,
  input: WorkCommand,
  at: number,
  append: AppendManual,
  models: DecisionModels = {},
  discuss = false,
) {
  const cmd = workCommand.parse(input)
  return commit(db, cmd, () => saveWork(db, cmd, at, append, models, discuss))
}
export function commitRequest(
  db: DatabaseSync,
  input: RequestCommand,
  at: number,
  append: AppendManual,
  models: DecisionModels = {},
  discuss = false,
) {
  const cmd = requestCommand.parse(input)
  return commit(db, cmd, () => saveRequest(db, cmd, at, append, models, discuss))
}

export function commitParticipation(
  db: DatabaseSync,
  input: ParticipationCommand,
  at: number,
  models: DecisionModels,
  discuss = false,
) {
  const cmd = participationCommand.parse(input)
  return commit(db, cmd, () => {
    const item = getWork(db, cmd.id)
    changeParticipation(db, item, cmd, at, models)
    if (cmd.action === 'pause')
      db.prepare('DELETE FROM discussion_turns WHERE workId=? AND decisionId=?').run(
        cmd.id,
        cmd.latest,
      )
    else scheduleDiscussion(db, item, models, discuss)
    return cmd.id
  })
}

export function commitDiscussion(
  db: DatabaseSync,
  input: DiscussionCommand,
  at: number,
  models: DecisionModels,
  enabled: boolean,
) {
  const cmd = discussionCommand.parse(input)
  return commit(db, cmd, () => {
    changeDiscussion(db, getWork(db, cmd.id), cmd, at, models, enabled)
    return cmd.id
  })
}

// One generic receipt per private conversation thread. No Telegram account,
// chat, message ID, sender, text, attachment or model input enters the journal.
export function commitPersonal(db: DatabaseSync, signal: WorkSignal, at: number, append: Append) {
  const { key, parent, reason, owner } = signal
  const origin = { source: 'telegram' as const, accountId: 'personal', eventId: parent ?? key }
  db.exec('BEGIN IMMEDIATE')
  try {
    install(db)
    const row = db
      .prepare(`SELECT id FROM work_requests WHERE source='telegram'
      AND accountId='personal' AND eventId=? ORDER BY id LIMIT 1`)
      .get(origin.eventId)
    let result: WorkResult | undefined
    if (row) {
      const item = getRequest(db, Number(row.id))
      if (reason !== 'reply') {
        result = { requestId: item.id, workId: item.workId }
      } else if (
        (item.status === 'accepted' || item.status === 'proposed') &&
        (item.workId === null || !closed(getWork(db, item.workId).state.status))
      ) {
        if (recordReply(db, item, key, at) && item.workId !== null) {
          logWork(
            db,
            item.workId,
            at,
            'telegram-reply:' + key,
            JSON.stringify({ requestId: item.id }),
            'New Telegram Personal reply on R-' + item.id,
            null,
          )
        }
        result = { requestId: item.id, workId: item.workId }
      }
    } else if (reason !== 'reply') {
      const description = {
        command: 'Review a /work command in Telegram Personal',
        mention: 'Review a mention in Telegram Personal',
        request: 'Review a direct request in Telegram Personal',
        manual: 'Follow up on a Telegram Personal message',
      }[reason]
      append({
        ...origin,
        kind: reason === 'mention' ? 'mention' : 'dm',
        channelId: 'private',
        threadId: key,
        messageId: key,
        senderId: 'Telegram Personal',
        senderKind: 'system',
        senderLabel: 'Telegram Personal',
        occurredAt: null,
        text: description,
        attachments: [],
      })
      const requestId = createRequest(db, origin, null, { description }, at)
      let workId: number | null = null
      if (signal.create) {
        const request = getRequest(db, requestId)
        changeRequest(db, request, { status: 'accepted' }, at)
        workId = saveWork(
          db,
          workCommand.parse({
            commandId: randomUUID(),
            action: 'fromRequest',
            requestId,
            requestVersion: 2,
            definition: {
              title: description + ' · R-' + requestId,
              priority: 'normal',
              owner,
              objective: 'Review the private source and address the request.',
              acceptanceCriteria: ['Record the outcome and review any reply in Telegram Personal.'],
            },
          }),
          at,
          () => {
            throw new MissingReference()
          },
          null,
        )
      }
      result = { requestId, workId }
    }
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
