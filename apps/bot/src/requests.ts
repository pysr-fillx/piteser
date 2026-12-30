import type { DatabaseSync } from 'node:sqlite'
import {
  canChangeRequest,
  request,
  requestStatus,
  type Request,
  type RequestCommand,
  type RequestStatus,
  type EventRef,
} from '@piteser/core/request'

export class WorkConflict extends Error {}
export class MissingReference extends Error {}

export function installRequests(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_requests (
      id INTEGER PRIMARY KEY,
      source TEXT NOT NULL, accountId TEXT NOT NULL, eventId TEXT NOT NULL,
      requestedBy TEXT NOT NULL,
      description TEXT NOT NULL, expectedResponse TEXT,
      workId INTEGER REFERENCES work(id),
      status TEXT NOT NULL CHECK(status IN ('proposed','accepted','fulfilled','declined','withdrawn')),
      version INTEGER NOT NULL,
      createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
      FOREIGN KEY(source,accountId,eventId) REFERENCES events(source,account_id,event_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS request_assignment ON work_requests(workId,status);
    CREATE INDEX IF NOT EXISTS request_origin ON work_requests(source,accountId,eventId);
    CREATE INDEX IF NOT EXISTS request_recent ON work_requests(updatedAt,id);
    CREATE TABLE IF NOT EXISTS request_history (
      requestId INTEGER NOT NULL REFERENCES work_requests(id),
      version INTEGER NOT NULL,
      note TEXT NOT NULL,
      snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),
      commandId TEXT UNIQUE,
      command TEXT CHECK(command IS NULL OR json_valid(command)),
      PRIMARY KEY(requestId,version)
    ) STRICT;
  `)
}

export function requestFromRow(row: Record<string, unknown>) {
  const { source, accountId, eventId, expectedResponse } = row
  return request.parse({
    ...row,
    eventRef: { source, accountId, eventId },
    expectedResponse: expectedResponse ?? undefined,
  })
}
export function getRequest(db: DatabaseSync, id: number, version?: number) {
  const row = db.prepare('SELECT * FROM work_requests WHERE id=?').get(id)
  if (!row) throw new MissingReference()
  const item = requestFromRow(row)
  if (version !== undefined && version !== item.version)
    throw new WorkConflict('This request changed. Reopen it before saving again.')
  return item
}

export function receiptFor(db: DatabaseSync, origin: EventRef) {
  const row = db
    .prepare('SELECT seq, sender_id FROM events WHERE source=? AND account_id=? AND event_id=?')
    .get(origin.source, origin.accountId, origin.eventId)
  if (!row) throw new MissingReference()
  return { seq: Number(row.seq), requestedBy: String(row.sender_id) }
}

function record(db: DatabaseSync, item: Request, note: string, command?: RequestCommand) {
  db.prepare(`INSERT INTO request_history(requestId,version,note,snapshot,commandId,command)
    VALUES (?,?,?,?,?,?)`).run(
    item.id,
    item.version,
    note,
    JSON.stringify(item),
    command?.commandId ?? null,
    command ? JSON.stringify(command) : null,
  )
}

export function createRequest(
  db: DatabaseSync,
  origin: EventRef,
  workId: number | null,
  fields: Pick<Request, 'description' | 'expectedResponse'>,
  at: number,
  command?: RequestCommand,
) {
  const { requestedBy } = receiptFor(db, origin)
  const row = db
    .prepare(`INSERT INTO work_requests
    (source,accountId,eventId,requestedBy,description,expectedResponse,workId,status,version,createdAt,updatedAt)
    VALUES(?,?,?,?,?,?,?,?,1,?,?)`)
    .run(
      origin.source,
      origin.accountId,
      origin.eventId,
      requestedBy,
      fields.description,
      fields.expectedResponse ?? null,
      workId,
      workId === null ? 'proposed' : 'accepted',
      at,
      at,
    )
  const item = getRequest(db, Number(row.lastInsertRowid))
  record(db, item, workId === null ? 'Proposed request' : 'Accepted on W-' + workId, command)
  return item.id
}

export function changeRequest(
  db: DatabaseSync,
  previous: Request,
  change:
    | Pick<Request, 'description' | 'expectedResponse'>
    | { status: RequestStatus }
    | { workId: number | null },
  at: number,
  command?: RequestCommand,
) {
  let note: string
  if ('status' in change) {
    if (!canChangeRequest(previous.status, change.status))
      throw new WorkConflict('This request cannot change to that status.')
    note = 'Changed status to ' + change.status
  } else if ('workId' in change) {
    const to = change.workId,
      from = previous.workId
    if (from === to) throw new WorkConflict('The request already has that assignment.')
    if (to !== null && !db.prepare('SELECT 1 FROM work WHERE id=?').get(to))
      throw new MissingReference()
    note =
      to === null
        ? 'Unassigned from W-' + from
        : from === null
          ? 'Assigned to W-' + to
          : 'Moved from W-' + from + ' to W-' + to
  } else note = 'Edited request details'
  const item = { ...previous, ...change, version: previous.version + 1, updatedAt: at }
  db.prepare(
    `UPDATE work_requests SET description=?,expectedResponse=?,status=?,workId=?,version=?,updatedAt=? WHERE id=?`,
  ).run(
    item.description,
    item.expectedResponse ?? null,
    item.status,
    item.workId,
    item.version,
    at,
    item.id,
  )
  record(db, item, note, command)
  return note
}

// The previous schema attached the request to a single work_sources row.
// Rebuild every recorded state in order, including old, detached obligations.
// Run inside the EventStore upgrade transaction so a failure leaves v1 usable.
export function legacyRequests(db: DatabaseSync) {
  return !!db.prepare("SELECT 1 FROM pragma_table_info('work_requests') WHERE name='linkId'").get()
}
export function upgradeRequests(db: DatabaseSync) {
  if (!legacyRequests(db)) return
  db.exec('ALTER TABLE work_requests RENAME TO linked_requests')
  installRequests(db)
  const rows = db
    .prepare(`
    SELECT r.id,r.description,r.status,r.updatedAt,s.source,s.accountId,s.eventId,
      s.workId,s.linkedAt,s.removedAt
    FROM linked_requests r LEFT JOIN work_sources s ON r.linkId=s.id ORDER BY r.id`)
    .all()
  const changes = db.prepare(`SELECT at,command->>'status' AS status FROM work_history
    WHERE workId=? AND command->>'action'='request' AND command->>'requestId'=? ORDER BY version`)
  for (const row of rows) {
    const { source, accountId, eventId } = row
    const origin = request.shape.eventRef.parse({ source, accountId, eventId })
    const { requestedBy } = receiptFor(db, origin)
    db.prepare(`INSERT INTO work_requests
      (id,source,accountId,eventId,requestedBy,description,workId,status,version,createdAt,updatedAt)
      VALUES(?,?,?,?,?,?,?,'accepted',1,?,?)`).run(
      row.id!,
      source!,
      accountId!,
      eventId!,
      requestedBy,
      row.description!,
      row.workId!,
      row.linkedAt!,
      row.linkedAt!,
    )
    const id = Number(row.id)
    let item = getRequest(db, id)
    record(db, item, 'Accepted on W-' + String(row.workId))
    // The old UI allowed any status correction. Import the recorded events
    // verbatim instead of applying today's transition rules retroactively.
    for (const change of changes.all(row.workId!, id)) {
      item = {
        ...item,
        status: requestStatus.parse(change.status),
        version: item.version + 1,
        updatedAt: Number(change.at),
      }
      record(db, item, 'Changed status to ' + item.status)
    }
    if (item.status !== row.status) {
      item = {
        ...item,
        status: requestStatus.parse(row.status),
        version: item.version + 1,
        updatedAt: Number(row.updatedAt),
      }
      record(db, item, 'Imported current status')
    }
    if (row.removedAt !== null) {
      item = { ...item, workId: null, version: item.version + 1, updatedAt: Number(row.removedAt) }
      record(db, item, 'Unassigned from W-' + String(row.workId))
    }
    db.prepare('UPDATE work_requests SET workId=?,status=?,version=?,updatedAt=? WHERE id=?').run(
      item.workId,
      item.status,
      item.version,
      item.updatedAt,
      id,
    )
  }
  db.exec(`
    DROP TABLE linked_requests;
    DROP INDEX IF EXISTS work_active_source;
    CREATE UNIQUE INDEX work_active_source ON work_sources(workId,source,accountId,eventId)
      WHERE removedAt IS NULL AND role!='request';
  `)
}

// An explicit Telegram reply revises its existing request. The content and
// provider identifiers stay behind the private source resolver.
export function recordReply(db: DatabaseSync, item: Request, token: string, at: number) {
  const commandId = 'telegram-reply:' + token
  if (db.prepare('SELECT 1 FROM request_history WHERE commandId=?').get(commandId)) return false
  db.prepare('UPDATE work_requests SET version=version+1,updatedAt=? WHERE id=?').run(at, item.id)
  const next = getRequest(db, item.id)
  record(db, next, 'New reply in Telegram Personal')
  db.prepare('UPDATE request_history SET commandId=? WHERE requestId=? AND version=?').run(
    commandId,
    next.id,
    next.version,
  )
  return true
}
