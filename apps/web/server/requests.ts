import type { DatabaseSync } from 'node:sqlite'
import type { z } from 'zod'
import { getRequest, requestFromRow } from '../../bot/src/requests.ts'
import type { Snapshot } from '../contract.ts'
import { requestDetail, requestList, type requestQuery } from '../work-contract.ts'
import { hasTable, projectReceipts } from './read.ts'

export function receiptFields(db: DatabaseSync) {
  const details = db.prepare("SELECT 1 FROM pragma_table_info('events') WHERE name='details'").get()
  return `
  e.seq,e.source,e.kind,e.account_id AS accountId,e.event_id AS eventId,
  e.channel_id AS channelId,e.thread_id AS threadId,e.message_id AS messageId,
  e.sender_id AS senderId,e.sender_kind AS senderKind,e.sender_label AS senderLabel,
  e.occurred_at AS occurredAt,e.received_at AS receivedAt,e.text,e.attachments,e.entities${details ? ',e.details' : ''}`
}
const join = `FROM work_requests r JOIN events e
  ON e.source=r.source AND e.account_id=r.accountId AND e.event_id=r.eventId
  LEFT JOIN work w ON w.id=r.workId`

export function requests(
  db: DatabaseSync | undefined,
  query: z.infer<typeof requestQuery>,
  sample: Snapshot['sample'],
) {
  const counts = {
    all: 0,
    unassigned: 0,
    proposed: 0,
    accepted: 0,
    fulfilled: 0,
    declined: 0,
    withdrawn: 0,
  }
  if (!db) return { counts, rows: [], next: null, sample }
  const { filter, offset, event, q } = query
  const fields: string[] = []
  const params: (string | number)[] = []
  if (event) {
    fields.push('e.seq=?')
    params.push(event)
  }
  if (q) {
    const matches = (column: string) => {
      params.push(q)
      return `instr(lower(${column}),lower(?))`
    }
    params.push(q, q)
    const search = [
      "lower('R-'||r.id)=lower(?)",
      "lower('W-'||r.workId)=lower(?)",
      matches('r.description'),
      matches('r.expectedResponse'),
      matches('r.requestedBy'),
      matches('e.sender_label'),
      matches("w.definition->>'title'"),
      `EXISTS (SELECT 1 FROM profiles p WHERE p.source=r.source AND p.account_id=r.accountId
       AND p.user_id=r.requestedBy AND (${matches('p.name')} OR ${matches("'@'||p.username")}))`,
    ]
    if (sample) {
      search.push(
        'r.requestedBy IN (SELECT key FROM json_each(?) WHERE instr(lower(value),lower(?)))',
      )
      params.push(JSON.stringify(sample), q)
    }
    fields.push('(' + search.join(' OR ') + ')')
  }
  const where = () => (fields.length ? ' WHERE ' + fields.join(' AND ') : '')
  for (const group of db
    .prepare(`SELECT r.status,count(*) AS n,sum(r.workId IS NULL) AS free
    ${join} ${where()} GROUP BY r.status`)
    .all(...params)) {
    counts[group.status as keyof typeof counts] = Number(group.n)
    counts.all += Number(group.n)
    counts.unassigned += Number(group.free)
  }
  if (filter === 'unassigned') fields.push('r.workId IS NULL')
  else if (filter !== 'all') {
    fields.push('r.status=?')
    params.push(filter)
  }
  const rows = db
    .prepare(`SELECT r.*,w.definition->>'title' AS workTitle,
      coalesce(e.sender_label,(SELECT coalesce(p.name,p.username) FROM profiles p WHERE p.source=r.source
        AND p.account_id=r.accountId AND p.user_id=r.requestedBy)) AS senderLabel
    ${join} ${where()} ORDER BY r.updatedAt DESC,r.id DESC LIMIT 40 OFFSET ?`)
    .all(...params, offset)
    .map((r) => ({ ...requestFromRow(r), senderLabel: r.senderLabel, workTitle: r.workTitle }))
  return requestList.parse({
    counts,
    rows,
    next: offset + rows.length < counts[filter] ? offset + rows.length : null,
    sample,
  })
}

export function requestInfo(
  db: DatabaseSync,
  id: number,
  sample: Snapshot['sample'],
  includeIntake = false,
) {
  const item = getRequest(db, id)
  const row = db
    .prepare(`SELECT ${receiptFields(db)},w.definition->>'title' AS workTitle ${join} WHERE r.id=?`)
    .get(id)!
  const [event] = projectReceipts(db, [row])
  const history = db
    .prepare('SELECT note,snapshot FROM request_history WHERE requestId=? ORDER BY version DESC')
    .all(id)
    .map((h) => ({ note: h.note, snapshot: JSON.parse(String(h.snapshot)) }))
  const intakeProject =
    includeIntake && hasTable(db, 'intake_proposals')
      ? db
          .prepare(
            'SELECT d.project FROM intake_proposals p JOIN intake_decisions d ON d.id=p.decisionId WHERE p.requestId=?',
          )
          .get(id)?.project
      : undefined
  return requestDetail.parse({
    item,
    event,
    intakeProject,
    workTitle: row.workTitle,
    sample,
    history,
  })
}
