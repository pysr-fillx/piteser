import { randomUUID } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { projectKey, type DecisionModels } from '@piteser/core/participation'
import { eventRef } from '@piteser/core/request'
import { closed } from '@piteser/core/work'
import { commitRequest, commitWork, getWork } from '../../bot/src/work.ts'
import { WorkConflict } from '../../bot/src/requests.ts'
import {
  intakePolicy,
  intakeScope,
  type IntakeCommand,
  type IntakeDecision,
  type IntakeScope,
} from '../intake-contract.ts'
import { hasTable } from './read.ts'

type Row = Record<string, SQLOutputValue>
export function installIntake(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS intake_policies (
      id INTEGER PRIMARY KEY AUTOINCREMENT, projectKey TEXT NOT NULL UNIQUE,
      version INTEGER NOT NULL, spec TEXT NOT NULL, model TEXT,
      enabledAt INTEGER, cursor INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS intake_decisions (
      id INTEGER PRIMARY KEY, policyId INTEGER NOT NULL, version INTEGER NOT NULL,
      project TEXT NOT NULL, model TEXT NOT NULL, seq INTEGER NOT NULL REFERENCES events(seq),
      thread TEXT NOT NULL, at INTEGER NOT NULL, action TEXT NOT NULL DEFAULT 'pending',
      reason TEXT NOT NULL DEFAULT '', lease INTEGER NOT NULL DEFAULT 0,
      requestId INTEGER, workId INTEGER, workVersion INTEGER, role TEXT,
      related TEXT NOT NULL DEFAULT '[]', feedback TEXT, reviewedAt INTEGER,
      UNIQUE(policyId,seq)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS intake_proposals (
      requestId INTEGER PRIMARY KEY,decisionId INTEGER NOT NULL UNIQUE REFERENCES intake_decisions(id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS intake_review ON intake_decisions(id) WHERE ${needsReview};
    CREATE INDEX IF NOT EXISTS intake_queue ON intake_decisions(policyId,action,id);
    CREATE INDEX IF NOT EXISTS intake_threads ON intake_decisions(policyId,version,thread,id);
    CREATE TABLE IF NOT EXISTS intake_attempts(policyId INTEGER NOT NULL,at INTEGER NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS intake_rate ON intake_attempts(at,policyId);
  `)
}

function conflict(message = 'This decision or policy changed. Refresh and try again.'): never {
  throw new WorkConflict(message)
}
export function changePolicy(
  db: DatabaseSync,
  cmd: Extract<IntakeCommand, { policy: unknown } | { version: number }>,
  model: string | null,
) {
  if ('policy' in cmd) {
    const key = projectKey(cmd.policy.project)
    if (
      !key ||
      db
        .prepare('SELECT id FROM intake_policies WHERE projectKey=? AND id!=?')
        .get(key, cmd.action === 'add' ? 0 : cmd.id)
    )
      conflict('Use a distinct project name or edit its existing policy.')
    const spec = JSON.stringify(cmd.policy)
    if (cmd.action === 'add') {
      db.prepare('INSERT INTO intake_policies(projectKey,version,spec) VALUES(?,1,?)').run(
        key,
        spec,
      )
    } else if (
      !db
        .prepare(
          'UPDATE intake_policies SET version=version+1,projectKey=?,spec=? WHERE id=? AND version=? AND enabledAt IS NULL',
        )
        .run(key, spec, cmd.id, cmd.version).changes
    )
      conflict()
    return
  }
  if (cmd.action === 'enable') {
    if (!model) conflict('Configure the intake model on the paired host first.')
    if (
      !db
        .prepare(`UPDATE intake_policies SET version=version+1,model=?,enabledAt=?,
      cursor=(SELECT coalesce(max(seq),0) FROM events)
      WHERE id=? AND version=? AND enabledAt IS NULL`)
        .run(model, Date.now(), cmd.id, cmd.version).changes
    )
      conflict()
  } else if (cmd.action === 'pause') {
    if (
      !db
        .prepare(
          'UPDATE intake_policies SET version=version+1,model=NULL,enabledAt=NULL WHERE id=? AND version=? AND enabledAt IS NOT NULL',
        )
        .run(cmd.id, cmd.version).changes
    )
      conflict()
    db.prepare(
      "UPDATE intake_decisions SET action='cancelled',reason='Policy paused.' WHERE policyId=? AND action='pending'",
    ).run(cmd.id)
  } else if (
    !db
      .prepare('DELETE FROM intake_policies WHERE id=? AND version=? AND enabledAt IS NULL')
      .run(cmd.id, cmd.version).changes
  )
    conflict()
}

function target(event: Row) {
  switch (event.source) {
    case 'github':
      return String(event.channel_id)
    case 'aws':
      return event.account_id + '@' + event.channel_id
    case 'slack':
    case 'telegram':
      return event.account_id + '/' + event.channel_id
    default:
      return 'local'
  }
}

function matches(scope: IntakeScope, event: Row) {
  if (scope.source !== event.source || (scope.kind !== '*' && scope.kind !== event.kind))
    return false
  const value = target(event)
  switch (scope.source) {
    case 'github': {
      const name = value.toLowerCase(),
        filter = scope.target.toLowerCase()
      return filter.endsWith('/*') ? name.startsWith(filter.slice(0, -1)) : name === filter
    }
    case 'aws':
      return scope.target === value || scope.target === event.account_id + '@*'
    case 'slack':
    case 'telegram':
      return (
        event.account_id !== 'personal' &&
        scope.target === value &&
        (event.sender_kind === 'human' || event.sender_kind === 'owner')
      )
    default:
      return event.user_input === 1
  }
}

// AWS thread_id is the service name. Never treat every session in a region as
// one conversation. Telegram Bot topics may likewise contain unrelated asks.
function threadKey(e: Row) {
  return JSON.stringify([
    e.source,
    e.account_id,
    e.channel_id,
    e.source === 'aws' ? e.message_id : e.thread_id,
  ])
}
const eventColumns =
  'e.seq,e.source,e.account_id,e.channel_id,e.thread_id,e.message_id,e.event_id,e.kind,e.sender_kind,e.occurred_at,e.received_at,e.user_input'

// A durable cursor sees events from every journal connection, including after
// restart. Moving the cursor and recording the eligible events are atomic.
export function collect(db: DatabaseSync, model: string) {
  const high = Number(db.prepare('SELECT coalesce(max(seq),0) AS seq FROM events').get()!.seq)
  const read = db.prepare(
    'SELECT ' + eventColumns + ' FROM events e WHERE seq>? ORDER BY seq LIMIT 500',
  )
  const insert =
    db.prepare(`INSERT INTO intake_decisions(policyId,version,project,model,seq,thread,at)
    VALUES(?,?,?,?,?,?,?)`)
  let more = false
  for (const p of db
    .prepare('SELECT * FROM intake_policies WHERE model=? AND cursor<?')
    .all(model, high)) {
    const spec = intakePolicy.parse(JSON.parse(String(p.spec)))
    const batch = read.all(p.cursor!)
    for (const event of batch) {
      if (Number(event.occurred_at ?? event.received_at) < Number(p.enabledAt)) continue
      if (!spec.scopes.some((s) => matches(s, event))) continue
      insert.run(
        p.id!,
        p.version!,
        spec.project,
        model,
        event.seq!,
        threadKey(event),
        event.received_at!,
      )
    }
    const cursor = Number(batch.at(-1)?.seq ?? high)
    db.prepare('UPDATE intake_policies SET cursor=? WHERE id=?').run(cursor, p.id!)
    if (cursor < high) more = true
  }
  return more
}

// A policy starts with new events only. Keep older conversation content
// private, but recognize a pre-existing Request or Work by its source IDs.
function conversation(event: Row) {
  const shared = event.source === 'slack' || event.source === 'github'
  const field = shared ? 'thread_id' : 'event_id'
  return { field, keys: [event.source!, event.account_id!, event.channel_id!, event[field]!] }
}
function projectWork(db: DatabaseSync, project: string, event: Row) {
  if (!hasTable(db, 'work')) return []
  const { field, keys } = conversation(event)
  db.function('intake_project_key', (value) => projectKey(String(value ?? '')))
  return db
    .prepare(`WITH conversation AS (
      SELECT e.source,e.account_id,e.event_id FROM events e
      WHERE e.source=? AND e.account_id=? AND e.channel_id=? AND e.${field}=?
    ), linked AS (
      SELECT s.workId FROM conversation c JOIN work_sources s ON s.source=c.source
        AND s.accountId=c.account_id AND s.eventId=c.event_id WHERE s.removedAt IS NULL
      UNION SELECT r.workId FROM conversation c JOIN work_requests r ON r.source=c.source
        AND r.accountId=c.account_id AND r.eventId=c.event_id WHERE r.workId IS NOT NULL
    )
    SELECT id,version,definition->>'title' AS title,state->>'status' AS status,id IN linked AS matched
    FROM work WHERE state->>'status' IN ('active','open','waiting') AND intake_project_key(definition->>'project')=?
    ORDER BY matched DESC,updatedAt DESC,id DESC LIMIT 20`)
    .all(...keys, projectKey(project))
    .map((row) => ({
      id: Number(row.id),
      version: Number(row.version),
      title: String(row.title).slice(0, 160),
      status: String(row.status),
      sameConversation: Boolean(row.matched),
    }))
}

function knownRequests(db: DatabaseSync, event: Row) {
  if (!hasTable(db, 'work_requests')) return []
  const { field, keys } = conversation(event)
  return db
    .prepare(`SELECT r.id,r.status,r.workId,e.seq FROM events e JOIN work_requests r
    ON r.source=e.source AND r.accountId=e.account_id AND r.eventId=e.event_id
    WHERE e.source=? AND e.account_id=? AND e.channel_id=? AND e.${field}=?
    ORDER BY e.seq=? DESC, r.status IN ('accepted','proposed') DESC, e.seq DESC,r.id DESC LIMIT 8`)
    .all(...keys, event.seq!)
}

function metadata(row: Row, scopes: IntakeScope[]) {
  const allowed = scopes.filter((scope) => matches(scope, row))
  // If two scopes overlap, the more restrictive text setting wins.
  if (!allowed.length) throw new Error('Outside intake scope')
  const details: Record<string, unknown> = JSON.parse(String(row.details ?? '{}'))
  const fields = ['action', 'status', 'service', 'sha', 'ref', 'number', 'attempt', 'errorCode']
  const info = Object.fromEntries(
    fields.flatMap((key) => {
      const value = details[key]
      return typeof value === 'string' || typeof value === 'number'
        ? [[key, String(value).slice(0, 100)]]
        : []
    }),
  )
  return {
    seq: Number(row.seq),
    source: row.source,
    target: target(row),
    kind: row.kind,
    messageId: row.message_id,
    senderKind: row.sender_kind,
    at: row.occurred_at ?? row.received_at,
    ...info,
    ...(allowed.every((s) => s.includeText) && { text: String(row.text).slice(0, 1000) }),
  }
}

export const waiting = `SELECT d.*,p.spec FROM intake_policies p JOIN intake_decisions d
 ON d.id=(SELECT min(q.id) FROM intake_decisions q WHERE q.policyId=p.id AND q.action='pending')
 WHERE p.version=d.version AND p.model=? AND p.model=d.model
 AND d.lease<=? AND (SELECT count(*) FROM intake_attempts a WHERE a.policyId=p.id AND a.at>?) < p.spec->>'hourlyLimit'
 ORDER BY d.id LIMIT 1`
export function claimIntake(db: DatabaseSync, model: string, now: number) {
  db.prepare('DELETE FROM intake_attempts WHERE at<=?').run(now - 3600000)
  const row = db.prepare(waiting).get(model, now, now - 3600000)
  if (!row) return
  const policy = intakePolicy.parse(JSON.parse(String(row.spec)))
  const events = db
    .prepare(`SELECT ${eventColumns},substr(e.text,1,1000) AS text,e.details,d.action,d.feedback FROM intake_decisions d
    JOIN events e ON e.seq=d.seq WHERE d.policyId=? AND d.version=? AND d.thread=? AND d.id<=?
    ORDER BY d.id DESC LIMIT 5`)
    .all(row.policyId!, row.version!, row.thread!, row.id!)
  const [current, ...prior] = events
  const context = {
    project: policy.project,
    instructions: policy.instructions,
    current: metadata(current!, policy.scopes),
    previous: prior
      .reverse()
      .map((e) => ({ ...metadata(e, policy.scopes), decision: e.action, feedback: e.feedback })),
    requests: knownRequests(db, current!),
    openWork: projectWork(db, policy.project, current!),
  }
  const lease = now + 60000
  db.prepare('UPDATE intake_decisions SET lease=?,related=? WHERE id=?').run(
    lease,
    JSON.stringify(prior.map((e) => e.seq)),
    row.id!,
  )
  db.prepare('INSERT INTO intake_attempts VALUES(?,?)').run(row.policyId!, now)
  return { id: Number(row.id), lease, context }
}
export type IntakeJob = NonNullable<ReturnType<typeof claimIntake>>

const origin = (row: Row) =>
  eventRef.parse({ source: row.source, accountId: row.account_id, eventId: row.event_id })
function noManual(): never {
  throw new Error('Intake requires an original event.')
}
function propose(db: DatabaseSync, row: Row, description: string) {
  const requestId = commitRequest(
    db,
    { action: 'create', commandId: randomUUID(), origin: origin(row), description },
    Date.now(),
    noManual,
  )
  // A matched existing Request keeps its original project association.
  db.prepare('INSERT INTO intake_proposals(requestId,decisionId) VALUES(?,?)').run(
    requestId,
    row.id!,
  )
  return requestId
}
function validSuggestion(db: DatabaseSync, row: Row) {
  if (!row.workId || !hasTable(db, 'work')) return false
  const w = getWork(db, Number(row.workId))
  return (
    !closed(w.state.status) &&
    w.version === row.workVersion &&
    projectKey(w.definition.project) === projectKey(String(row.project))
  )
}
export function finishIntake(db: DatabaseSync, job: IntakeJob, result: IntakeDecision | undefined) {
  const row = db
    .prepare(`SELECT d.*,e.source,e.account_id,e.event_id,e.message_id,e.channel_id,e.thread_id FROM intake_decisions d
    JOIN events e ON e.seq=d.seq JOIN intake_policies p ON p.id=d.policyId AND p.version=d.version
    WHERE d.id=? AND d.lease=? AND d.action='pending'`)
    .get(job.id, job.lease)
  if (!row) return
  const workId = result?.action === 'link' ? result.workId : undefined
  const work = job.context.openWork.find((w) => w.id === workId)
  if (
    result?.action === 'link' &&
    (!work || !validSuggestion(db, { ...row, workId: work.id, workVersion: work.version }))
  )
    result = undefined
  let requestId: number | null = null
  let reason =
    result?.reason ?? 'No valid response or the suggested Work changed. Retry or review manually.'
  if (result?.action === 'propose') {
    const existing = knownRequests(db, row).find(
      (r) =>
        r.seq === row.seq ||
        (row.source !== 'telegram' && (r.status === 'proposed' || r.status === 'accepted')),
    )
    if (existing) {
      requestId = Number(existing.id)
      reason = 'Already tracked by R-' + requestId + '. ' + reason
    } else requestId = propose(db, row, result.description)
  }
  db.prepare(`UPDATE intake_decisions SET action=?,reason=?,requestId=?,workId=?,workVersion=?,role=?,lease=0
    WHERE id=?`).run(
    result?.action ?? 'failed',
    reason,
    requestId,
    result && work ? work.id : null,
    result && work ? work.version : null,
    result?.action === 'link' ? result.role : null,
    job.id,
  )
}

const needsReview = "feedback IS NULL AND action IN ('propose','notify','escalate','link','failed')"
export function reviewCount(db: DatabaseSync) {
  if (!hasTable(db, 'intake_decisions')) return 0
  return Number(
    db.prepare('SELECT count(*) AS n FROM intake_decisions WHERE ' + needsReview).get()!.n,
  )
}

export function reviewIntake(
  db: DatabaseSync,
  cmd: Exclude<IntakeCommand, { policy: unknown } | { version: number }>,
  models: DecisionModels,
  discussion: boolean,
  model: string | null,
) {
  const row = db
    .prepare(`SELECT d.*,e.source,e.account_id,e.event_id,e.message_id,e.channel_id,e.thread_id,p.model AS activeModel,p.version AS activeVersion
    FROM intake_decisions d JOIN events e ON e.seq=d.seq LEFT JOIN intake_policies p ON p.id=d.policyId
    WHERE d.id=?`)
    .get(cmd.id)
  if (!row || row.feedback || row.action === 'pending' || row.action === 'cancelled') conflict()
  const active =
    row.version === row.activeVersion && row.model === row.activeModel && row.model === model
  if (cmd.action === 'retry') {
    if (row.action !== 'failed' || !active) conflict()
    db.prepare("UPDATE intake_decisions SET action='pending',reason='',lease=0 WHERE id=?").run(
      cmd.id,
    )
    return
  }
  if (cmd.action === 'apply') {
    if (row.action !== 'link' || !active || !validSuggestion(db, row))
      conflict('Work or the policy changed. Review the current Work before linking.')
    commitWork(
      db,
      {
        action: 'link',
        commandId: randomUUID(),
        id: Number(row.workId),
        version: Number(row.workVersion),
        origin: origin(row),
        link: { role: row.role === 'evidence' ? 'evidence' : 'context' },
      },
      Date.now(),
      noManual,
      models,
      discussion,
    )
  }
  let requestId = row.requestId
  if (cmd.action === 'promote') {
    if (requestId) conflict()
    const previous = knownRequests(db, row).find((r) => r.seq === row.seq)
    requestId = previous?.id ?? propose(db, row, cmd.description)
  }
  db.prepare('UPDATE intake_decisions SET feedback=?,reviewedAt=?,requestId=? WHERE id=?').run(
    cmd.action,
    Date.now(),
    requestId ?? null,
    cmd.id,
  )
}

export function intakeRows(
  db: DatabaseSync,
  filter: string,
  model: string | null,
  before?: number,
  policy?: number,
) {
  const where = [filter === 'all' ? '1' : filter === 'review' ? needsReview : 'action=?']
  const params: (string | number)[] = where[0] === 'action=?' ? [filter] : []
  if (before) {
    where.push('d.id<?')
    params.push(before)
  }
  if (policy) {
    where.push('d.policyId=?')
    params.push(policy)
  }
  const result = db
    .prepare(`SELECT d.*,e.source,e.account_id,e.channel_id,e.kind,substr(e.text,1,240) AS preview,
    p.version AS activeVersion,p.model AS activeModel FROM intake_decisions d JOIN events e ON e.seq=d.seq
    LEFT JOIN intake_policies p ON p.id=d.policyId WHERE ${where.join(' AND ')}
    ORDER BY d.id DESC LIMIT 31`)
    .all(...params)
  const rows = result.slice(0, 30).map((row) => {
    const active =
      row.version === row.activeVersion && row.model === row.activeModel && row.model === model
    return {
      ...row,
      target: target(row),
      related: JSON.parse(String(row.related)),
      workTitle: row.workId ? getWork(db, Number(row.workId)).definition.title : null,
      canRetry: active && row.action === 'failed',
      canLink: active && row.action === 'link' && validSuggestion(db, row),
    }
  })
  return { rows, next: result.length > 30 ? Number(result[29]!.id) : null }
}
export function readPolicies(db: DatabaseSync) {
  return db
    .prepare(`SELECT p.*,
    (SELECT count(*) FROM intake_decisions WHERE policyId=p.id AND action='pending') AS pending,
    (SELECT count(*) FROM intake_attempts WHERE policyId=p.id AND at>?) AS used
    FROM intake_policies p ORDER BY p.projectKey`)
    .all(Date.now() - 3600000)
    .map((p) => ({
      ...p,
      policy: intakePolicy.parse(JSON.parse(String(p.spec))),
      enabled: p.enabledAt != null,
    }))
}
export function readProjects(db: DatabaseSync, models?: DecisionModels) {
  const names = new Map<string, string>()
  for (const team of models?.projects ?? []) names.set(projectKey(team.project), team.project)
  if (hasTable(db, 'work')) {
    for (const r of db
      .prepare(
        "SELECT definition->>'project' AS name FROM work WHERE definition->>'project' IS NOT NULL ORDER BY updatedAt DESC LIMIT 200",
      )
      .all()) {
      const name = String(r.name).replace(/\s+#\d+$/, '')
      if (!names.has(projectKey(name))) names.set(projectKey(name), name)
    }
  }
  return [...names.values()]
}
export function readTargets(db: DatabaseSync) {
  const rows = db
    .prepare(`SELECT source,account_id,channel_id FROM
    (SELECT source,account_id,channel_id FROM events ORDER BY seq DESC LIMIT 5000)
    WHERE source IN ('slack','telegram','github','aws') AND account_id!='personal'
    UNION SELECT source,account_id,channel_id FROM checkpoints WHERE source IN ('github','aws')
    ORDER BY source,channel_id LIMIT 1500`)
    .all()
  return rows
    .map((e) => ({ source: e.source, target: target(e) }))
    .filter((scope) => intakeScope.safeParse({ ...scope, kind: '*', includeText: false }).success)
}
