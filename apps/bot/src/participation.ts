import type { DatabaseSync } from 'node:sqlite'
import { closed, type Work } from '@piteser/core/work'
import {
  decision,
  agentsForProject,
  workAgentLeaseMs,
  modelChanged,
  type ProjectAgent,
  type AgentDecision,
  type DecisionContext,
  type DecisionModels,
  type ParticipationCommand,
  type WorkAgentId,
} from '@piteser/core/participation'
import { WorkConflict } from './requests.ts'

export function installParticipation(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_decisions (
      id INTEGER PRIMARY KEY, workId INTEGER NOT NULL, workVersion INTEGER NOT NULL,
      agentId TEXT NOT NULL, model TEXT, at INTEGER NOT NULL, trigger TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('join','watch','pass','pending','superseded','failed','paused','ended')),
      reason TEXT NOT NULL, leaseUntil INTEGER NOT NULL DEFAULT 0,
      commandId TEXT UNIQUE, command TEXT,
      FOREIGN KEY(workId,workVersion) REFERENCES work_history(workId,version)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS decision_history ON agent_decisions(workId,agentId,id);
    CREATE UNIQUE INDEX IF NOT EXISTS pending_decision ON agent_decisions(agentId,workId) WHERE action='pending';
    CREATE TABLE IF NOT EXISTS work_participation (
      workId INTEGER NOT NULL REFERENCES work(id), agentId TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('joined','watching','paused')),
      since INTEGER NOT NULL, decisionId INTEGER NOT NULL REFERENCES agent_decisions(id),
      PRIMARY KEY(workId,agentId)
    ) STRICT;
  `)
}

// Older journals have no structured event details. Never infer outcomes from
// free-form receipt text or include workflow names, URLs or other metadata.
function workflowOutcomes(db: DatabaseSync, workId: number) {
  if (!db.prepare("SELECT 1 FROM pragma_table_info('events') WHERE name='details'").get()) return []
  return db
    .prepare(`SELECT DISTINCT CASE WHEN json_valid(e.details) THEN e.details->>'action' END AS outcome
      FROM work_sources s JOIN events e
      ON e.source=s.source AND e.account_id=s.accountId AND e.event_id=s.eventId
      WHERE s.workId=? AND s.removedAt IS NULL AND e.source='github' AND e.kind='workflow'
      ORDER BY outcome`)
    .all(workId)
    .map((row) => String(row.outcome))
    .filter((value) =>
      [
        'success',
        'failure',
        'cancelled',
        'skipped',
        'timed_out',
        'action_required',
        'neutral',
      ].includes(value),
    )
}

// Participation and discussion share this Work allowlist. An independent
// participation review never sees other agents' decisions or the conversation.
export function decisionContext(db: DatabaseSync, item: Work): DecisionContext {
  const { title, objective, acceptanceCriteria, priority, project } = item.definition
  const counts = db
    .prepare(`SELECT
    (SELECT count(*) FROM work_sources WHERE workId=? AND role='evidence' AND removedAt IS NULL) AS evidence,
    (SELECT count(*) FROM work_requests WHERE workId=? AND status='accepted') AS pending`)
    .get(item.id, item.id)!
  return {
    title,
    objective,
    acceptanceCriteria,
    priority,
    project,
    status: item.state.status,
    evidence: Number(counts.evidence),
    evidenceKinds: db
      .prepare(`SELECT DISTINCT e.kind FROM work_sources s JOIN events e
      ON e.source=s.source AND e.account_id=s.accountId AND e.event_id=s.eventId
      WHERE s.workId=? AND s.role='evidence' AND s.removedAt IS NULL ORDER BY e.kind LIMIT 12`)
      .all(item.id)
      .map((row) => String(row.kind))
      .filter((kind) => /^[a-z_]{1,32}$/.test(kind)),
    workflowOutcomes: workflowOutcomes(db, item.id),
    pendingRequests: Number(counts.pending),
  }
}

function participate(
  db: DatabaseSync,
  workId: number,
  agentId: string,
  decisionId: number,
  action: string,
  at: number,
) {
  if (action === 'pass' || action === 'ended') {
    db.prepare('DELETE FROM work_participation WHERE workId=? AND agentId=?').run(workId, agentId)
  } else if (action === 'join' || action === 'watch' || action === 'paused') {
    const status = action === 'join' ? 'joined' : action === 'watch' ? 'watching' : 'paused'
    db.prepare(`INSERT INTO work_participation(workId,agentId,status,since,decisionId) VALUES(?,?,?,?,?)
      ON CONFLICT(workId,agentId) DO UPDATE SET status=excluded.status,decisionId=excluded.decisionId,
      since=CASE WHEN status=excluded.status THEN since ELSE excluded.since END`).run(
      workId,
      agentId,
      status,
      at,
      decisionId,
    )
  }
}

function review(
  db: DatabaseSync,
  item: Work,
  agent: ProjectAgent,
  at: number,
  trigger: string,
  cmd?: ParticipationCommand,
) {
  const agentId = agent.key
  const current = db
    .prepare('SELECT status FROM work_participation WHERE workId=? AND agentId=?')
    .get(item.id, agentId)
  const paused = current?.status === 'paused'
  if (cmd) {
    const latest = db
      .prepare(
        'SELECT id,workVersion,action,model FROM agent_decisions WHERE workId=? AND agentId=? ORDER BY id DESC LIMIT 1',
      )
      .get(item.id, agentId)
    if (
      item.version !== cmd.version ||
      (latest?.id ?? null) !== cmd.latest ||
      closed(item.state.status)
    )
      throw new WorkConflict('This item changed. Refresh before saving again.')
    if (
      paused !== (cmd.action === 'resume') ||
      (cmd.action === 'review' &&
        latest &&
        latest.workVersion === item.version &&
        latest.action !== 'failed' &&
        latest.action !== 'superseded' &&
        !modelChanged(agent.model, typeof latest.model === 'string' ? latest.model : null))
    )
      throw new WorkConflict('This agent has already reviewed the work.')
    if (paused)
      db.prepare('DELETE FROM work_participation WHERE workId=? AND agentId=?').run(
        item.id,
        agentId,
      )
  } else if (paused) return

  // Supersede queued AND in-flight reviews inside the same commit as the edit.
  const superseded = db
    .prepare(`UPDATE agent_decisions SET action='superseded',reason='A newer change replaced this review.'
    WHERE workId=? AND agentId=? AND action='pending'`)
    .run(item.id, agentId)
  const remote = agent.model
  let model: string | null = null
  let result
  if (closed(item.state.status)) {
    if (!current && !superseded.changes) return
    result = { action: 'ended', reason: 'Work was ' + item.state.status + '.' }
  } else if (cmd?.action === 'pause') {
    result = { action: 'paused', reason: 'Participation was paused for this work.' }
  } else {
    model = remote ?? agent.decisionModel!.name
    result = remote
      ? { action: 'pending', reason: 'Reviewing the latest work changes.' }
      : decision.parse(agent.decisionModel!.decide(decisionContext(db, item)))
  }
  const row = db
    .prepare(`INSERT INTO agent_decisions(workId,workVersion,agentId,at,trigger,action,reason,model,commandId,command)
    VALUES(?,?,?,?,?,?,?,?,?,?)`)
    .run(
      item.id,
      item.version,
      agentId,
      at,
      trigger,
      result.action,
      result.reason,
      model,
      cmd?.commandId ?? null,
      cmd ? JSON.stringify(cmd) : null,
    )
  participate(db, item.id, agentId, Number(row.lastInsertRowid), result.action, at)
}

export function reviewWork(
  db: DatabaseSync,
  item: Work,
  at: number,
  trigger: string,
  models: DecisionModels,
) {
  const agents = agentsForProject(item.definition.project, models)
  // A project transfer must retire old memberships, pauses and in-flight answers
  // even when the destination team has a role with the same name.
  const keys = JSON.stringify(agents.map((a) => a.key))
  db.prepare(`UPDATE agent_decisions SET action='superseded',reason='The project team changed.'
    WHERE workId=? AND action='pending' AND agentId NOT IN (SELECT value FROM json_each(?))`).run(
    item.id,
    keys,
  )
  db.prepare(
    `DELETE FROM work_participation WHERE workId=? AND agentId NOT IN (SELECT value FROM json_each(?))`,
  ).run(item.id, keys)
  for (const agent of agents) review(db, item, agent, at, trigger)
}

export function changeParticipation(
  db: DatabaseSync,
  item: Work,
  cmd: ParticipationCommand,
  at: number,
  models: DecisionModels,
) {
  const triggers = {
    pause: 'Paused by owner',
    resume: 'Resumed by owner',
    review: 'Review requested',
  }
  const agent = agentsForProject(item.definition.project, models).find((a) => a.id === cmd.agentId)
  if (!agent) throw new WorkConflict('This agent is not on the project team.')
  review(db, item, agent, at, triggers[cmd.action], cmd)
}

export type DecisionJob = {
  id: number
  agentId: WorkAgentId
  key: string
  model: string
  leaseUntil: number
  context: DecisionContext
}

// Only lease while the review is outstanding. No transaction or file handle
// needs to remain open while waiting for a provider.
export function claimDecision(
  db: DatabaseSync,
  now: number,
  agentId: WorkAgentId,
  getWork: (db: DatabaseSync, id: number) => Work,
): DecisionJob | undefined {
  db.exec('BEGIN IMMEDIATE')
  try {
    const row = db
      .prepare(`UPDATE agent_decisions SET leaseUntil=? WHERE id=(
      SELECT id FROM agent_decisions WHERE (agentId=? OR agentId GLOB ?) AND action='pending' AND leaseUntil<=? ORDER BY id LIMIT 1
    ) RETURNING id,agentId,model,workId,leaseUntil`)
      .get(now + workAgentLeaseMs, agentId, agentId + '@*', now)
    const job = row && {
      id: Number(row.id),
      agentId,
      key: String(row.agentId),
      model: String(row.model),
      leaseUntil: Number(row.leaseUntil),
      context: decisionContext(db, getWork(db, Number(row.workId))),
    }
    db.exec('COMMIT')
    return job
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function finishDecision(
  db: DatabaseSync,
  job: DecisionJob,
  result: AgentDecision | undefined,
  at: number,
) {
  const resolved = decision.safeParse(result)
  const { action, reason } = resolved.success
    ? resolved.data
    : { action: 'failed', reason: 'The model could not complete this review.' }
  db.exec('BEGIN IMMEDIATE')
  try {
    const row = db
      .prepare(`UPDATE agent_decisions SET action=?,reason=?,at=?
      WHERE id=? AND action='pending' AND agentId=? AND model=? AND leaseUntil=? AND leaseUntil>?
        AND workVersion=(SELECT version FROM work WHERE id=workId)
      RETURNING workId`)
      .get(action, reason, at, job.id, job.key, job.model, job.leaseUntil, at)
    if (row) participate(db, Number(row.workId), job.key, job.id, action, at)
    db.exec('COMMIT')
    return !!row
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
