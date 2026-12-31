import type { DatabaseSync } from 'node:sqlite'
import {
  discussionMessage,
  discussionResponse,
  type DiscussionCommand,
  type DiscussionMessage,
  type DiscussionResponse,
  type DiscussionState,
} from '@piteser/core/discussion'
import {
  agentsForProject,
  workAgentLeaseMs,
  projectKey,
  type DecisionContext,
  type DecisionModels,
  type WorkAgentId,
} from '@piteser/core/participation'
import { closed, type Work } from '@piteser/core/work'
import { decisionContext } from './participation.ts'
import { MissingReference, WorkConflict } from './requests.ts'

const outstanding =
  "resolvedAt IS NULL AND kind IN ('dependency','blocker','disagreement','commitment')"

export function installDiscussion(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS discussion_commands (
      commandId TEXT PRIMARY KEY, workId INTEGER NOT NULL REFERENCES work(id),
      at INTEGER NOT NULL, command TEXT NOT NULL CHECK(json_valid(command))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS discussion_messages (
      id INTEGER PRIMARY KEY, workId INTEGER NOT NULL, workVersion INTEGER NOT NULL,
      at INTEGER NOT NULL, agentId TEXT, model TEXT, sharedProject TEXT,
      kind TEXT NOT NULL, text TEXT NOT NULL, replyTo INTEGER,
      mentions TEXT NOT NULL CHECK(json_valid(mentions)), resolvedAt INTEGER,
      UNIQUE(workId,id), FOREIGN KEY(workId,replyTo) REFERENCES discussion_messages(workId,id),
      FOREIGN KEY(workId,workVersion) REFERENCES work_history(workId,version)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS discussion_context ON discussion_messages(workId,sharedProject,id);
    CREATE INDEX IF NOT EXISTS discussion_open ON discussion_messages(workId,sharedProject,id)
      WHERE ${outstanding};
    CREATE TABLE IF NOT EXISTS discussion_turns (
      id INTEGER PRIMARY KEY AUTOINCREMENT, workId INTEGER NOT NULL REFERENCES work(id),
      decisionId INTEGER NOT NULL REFERENCES agent_decisions(id), triggerId INTEGER,
      direct INTEGER NOT NULL, followup INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','posted','silent','failed')),
      leaseUntil INTEGER NOT NULL DEFAULT 0, UNIQUE(workId,decisionId,followup),
      FOREIGN KEY(workId,triggerId) REFERENCES discussion_messages(workId,id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS pending_turns ON discussion_turns(workId,leaseUntil) WHERE status='pending';
    CREATE INDEX IF NOT EXISTS pending_team ON agent_decisions(workId) WHERE action='pending';
    CREATE TRIGGER IF NOT EXISTS decline_discussion AFTER UPDATE OF action ON agent_decisions
      WHEN OLD.action='pending' AND NEW.action NOT IN ('join','pending')
      BEGIN
        DELETE FROM discussion_turns WHERE workId=NEW.workId AND decisionId=NEW.id;
      END;
  `)
}

function installed(db: DatabaseSync) {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE name='discussion_turns'").get()
}

function message(row: Record<string, unknown>) {
  return discussionMessage.parse({ ...row, mentions: JSON.parse(String(row.mentions)) })
}

export function readDiscussion(
  db: DatabaseSync,
  item: Work,
  models: DecisionModels,
  enabled: boolean,
): DiscussionState {
  const active = enabled && agentsForProject(item.definition.project, models).some((a) => a.model)
  const state: DiscussionState = {
    enabled: active,
    messages: [],
    pending: 0,
    failed: 0,
    allSilent: false,
  }
  if (!installed(db)) return state
  state.messages = db
    .prepare('SELECT * FROM discussion_messages WHERE workId=? ORDER BY id')
    .all(item.id)
    .map(message)
  if (active) {
    const counts = db
      .prepare(`SELECT min(status='silent') AS allSilent, count(*) FILTER(WHERE status='pending') AS pending,
      count(*) FILTER(WHERE status='failed') AS failed FROM discussion_turns WHERE workId=?`)
      .get(item.id)!
    state.pending = Number(counts.pending)
    state.failed = Number(counts.failed)
    state.allSilent = counts.allSilent === 1
  }
  return state
}

// Bind each turn to a particular review. A failed or outdated review can
// leave an earlier membership intact, but cannot speak for a new revision.
function reviewers(db: DatabaseSync, item: Work, models: DecisionModels) {
  const latest = db.prepare(`SELECT d.id,d.workVersion,d.model,d.action,d.reason,p.status
    FROM agent_decisions d LEFT JOIN work_participation p ON p.decisionId=d.id
      AND p.workId=d.workId AND p.agentId=d.agentId
    WHERE d.workId=? AND d.agentId=? ORDER BY d.id DESC LIMIT 1`)
  return agentsForProject(item.definition.project, models).flatMap(({ id, key, model }) => {
    if (!model) return []
    const row = latest.get(item.id, key)
    if (!row || row.workVersion !== item.version || row.model !== model) return []
    const pending = row.action === 'pending'
    if (!pending && !(row.action === 'join' && row.status === 'joined')) return []
    return [{ id, key, model, decisionId: Number(row.id), pending, reason: String(row.reason) }]
  })
}

// One live round per Work. New input replaces old leases atomically. Reopening
// a journal only resumes existing turns and never backfills historical Work.
export function scheduleDiscussion(
  db: DatabaseSync,
  item: Work,
  models: DecisionModels | null,
  enabled: boolean,
  triggerId: number | null = null,
  targets: WorkAgentId[] = [],
) {
  db.prepare('DELETE FROM discussion_turns WHERE workId=?').run(item.id)
  if (!enabled || !models || closed(item.state.status)) return false
  const team = reviewers(db, item, models)
  const queue = db.prepare(`INSERT INTO discussion_turns(workId,decisionId,triggerId,direct)
    VALUES(?,?,?,?)`)
  for (const agent of team)
    queue.run(item.id, agent.decisionId, triggerId, Number(targets.includes(agent.id)))
  return team.some((agent) => !agent.pending)
}

type Post = Extract<DiscussionResponse, { action: 'post' }>
function publish(
  db: DatabaseSync,
  workId: number,
  version: number,
  at: number,
  post: Post,
  sharedProject: string | null,
  agentId: WorkAgentId | null,
  model: string | null,
) {
  const row = db
    .prepare(`INSERT INTO discussion_messages
    (workId,workVersion,at,agentId,model,sharedProject,kind,text,replyTo,mentions)
    VALUES(?,?,?,?,?,?,?,?,?,?)`)
    .run(
      workId,
      version,
      at,
      agentId,
      model,
      sharedProject,
      post.kind,
      post.text,
      post.replyTo,
      JSON.stringify(post.mentions),
    )
  return Number(row.lastInsertRowid)
}

export function changeDiscussion(
  db: DatabaseSync,
  item: Work,
  cmd: DiscussionCommand,
  at: number,
  models: DecisionModels,
  enabled: boolean,
) {
  if (item.version !== cmd.version || closed(item.state.status))
    throw new WorkConflict('This work changed or closed. Refresh before contributing.')
  if (cmd.action === 'post') {
    const team = agentsForProject(item.definition.project, models)
    if (cmd.mentions.some((id) => !team.some((a) => a.id === id)))
      throw new WorkConflict('Mention an agent on this project team.')
    const targets = [...cmd.mentions]
    if (cmd.replyTo !== null) {
      const parent = db
        .prepare('SELECT agentId FROM discussion_messages WHERE workId=? AND id=?')
        .get(item.id, cmd.replyTo)
      if (!parent) throw new MissingReference()
      if (parent.agentId) targets.push(parent.agentId as WorkAgentId)
    }
    const shared = enabled && team.some((a) => a.model) ? projectKey(item.definition.project) : null
    const id = publish(db, item.id, item.version, at, cmd, shared, null, null)
    scheduleDiscussion(db, item, models, enabled, id, targets)
  } else if (cmd.action === 'discuss') {
    if (!scheduleDiscussion(db, item, models, enabled))
      throw new WorkConflict('Discussion needs a joined AI agent on the current work revision.')
  } else {
    const resolve = cmd.action === 'resolve'
    const result = db
      .prepare(`UPDATE discussion_messages SET resolvedAt=?
      WHERE workId=? AND id=? AND (resolvedAt IS NULL)=?`)
      .run(resolve ? at : null, item.id, cmd.messageId, Number(resolve))
    if (!result.changes) throw new WorkConflict('Refresh to check this message and its status.')
    db.prepare('DELETE FROM discussion_turns WHERE workId=?').run(item.id)
  }
  db.prepare('INSERT INTO discussion_commands(commandId,workId,at,command) VALUES(?,?,?,?)').run(
    cmd.commandId,
    item.id,
    at,
    JSON.stringify(cmd),
  )
}

// A pending decision holds only its Work. The maximum lease per Work prevents
// two processes from taking different turns in the same conversation.
const ready = `SELECT t.workId,max(t.leaseUntil) AS due FROM discussion_turns t
  JOIN agent_decisions d ON d.id=t.decisionId
  WHERE t.status='pending' AND d.action='join'
    AND NOT EXISTS (SELECT 1 FROM agent_decisions p WHERE p.workId=t.workId AND p.action='pending')
  GROUP BY t.workId ORDER BY due,t.workId LIMIT 1`

export function discussionDue(db: DatabaseSync): number | null {
  const row = installed(db) && db.prepare(ready).get()
  return row ? Number(row.due) : null
}

type DiscussionContext = DecisionContext & {
  joined: WorkAgentId[]
  intents: Partial<Record<WorkAgentId, string>>
  triggerId: number | null
  messages: DiscussionMessage[]
}
export type DiscussionJob = {
  id: number
  workId: number
  workVersion: number
  agentId: WorkAgentId
  key: string
  model: string
  leaseUntil: number
  context: DiscussionContext
  peers: Partial<Record<WorkAgentId, number>>
}

function transaction<T>(db: DatabaseSync, apply: () => T) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = apply()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function loadContext(
  db: DatabaseSync,
  item: Work,
  team: ReturnType<typeof reviewers>,
  triggerId: number | null,
) {
  const context: DiscussionContext = {
    ...decisionContext(db, item),
    joined: team.map((a) => a.id),
    intents: Object.fromEntries(team.map((a) => [a.id, a.reason])),
    triggerId,
    messages: [],
  }
  // Leave room for a complete triggering message even for multibyte Work fields.
  const shorter = (s: string) => s.slice(0, Math.floor(s.length / 2)) + '…'
  while (Buffer.byteLength(JSON.stringify(context)) > 25_000) {
    context.objective = shorter(context.objective)
    context.acceptanceCriteria = context.acceptanceCriteria.map(shorter)
  }
  const thread = [item.id, projectKey(item.definition.project)] as const
  const recent = db
    .prepare(`SELECT * FROM discussion_messages WHERE workId=? AND sharedProject=?
    ORDER BY id DESC LIMIT 24`)
    .all(...thread)
    .map(message)
  const open = db
    .prepare(`SELECT * FROM discussion_messages WHERE workId=? AND sharedProject=?
      AND ${outstanding} ORDER BY id DESC LIMIT 6`)
    .all(...thread)
    .map(message)
  const trigger = recent.find((m) => m.id === triggerId)
  const parent =
    trigger?.replyTo &&
    db
      .prepare('SELECT * FROM discussion_messages WHERE workId=? AND sharedProject=? AND id=?')
      .get(...thread, trigger.replyTo)
  // Prefer the direct exchange, then retain open coordination topics even
  // when a busy conversation has pushed them outside the recent window.
  let budget = 14_000
  for (const m of [trigger, parent && message(parent), recent[0], ...open, ...recent]) {
    if (!m || context.messages.some((seen) => seen.id === m.id)) continue
    const bytes = Buffer.byteLength(JSON.stringify(m)) + 1
    if (bytes > budget) continue
    budget -= bytes
    context.messages.push(m)
  }
  context.messages.sort((a, b) => a.id - b.id)
  return context
}

export function claimDiscussion(
  db: DatabaseSync,
  now: number,
  models: DecisionModels,
  getWork: (db: DatabaseSync, id: number) => Work,
): DiscussionJob | undefined {
  if (!installed(db)) return
  return transaction(db, () => {
    for (;;) {
      const next = db.prepare(ready).get()
      if (!next || Number(next.due) > now) return
      const item = getWork(db, Number(next.workId))
      const team = closed(item.state.status)
        ? []
        : reviewers(db, item, models).filter((a) => !a.pending)
      // A restart can change the roster or provider models without a Work edit.
      db.prepare(`DELETE FROM discussion_turns WHERE workId=? AND decisionId NOT IN
        (SELECT value FROM json_each(?))`).run(
        item.id,
        JSON.stringify(team.map((a) => a.decisionId)),
      )
      const leaseUntil = now + workAgentLeaseMs
      const turn = db
        .prepare(`UPDATE discussion_turns SET leaseUntil=? WHERE id=(
        SELECT id FROM discussion_turns WHERE workId=? AND status='pending'
        ORDER BY direct DESC,id LIMIT 1
      ) RETURNING id,decisionId,triggerId`)
        .get(leaseUntil, item.id)
      if (!turn) continue
      const agent = team.find((a) => a.decisionId === turn.decisionId)!
      return {
        id: Number(turn.id),
        workId: item.id,
        workVersion: item.version,
        agentId: agent.id,
        key: agent.key,
        model: agent.model,
        leaseUntil,
        peers: Object.fromEntries(team.map((a) => [a.id, a.decisionId])),
        context: loadContext(
          db,
          item,
          team,
          turn.triggerId === null ? null : Number(turn.triggerId),
        ),
      }
    }
  })
}

export function finishDiscussion(
  db: DatabaseSync,
  job: DiscussionJob,
  result: DiscussionResponse | undefined,
  at: number,
) {
  return transaction(db, () => {
    const parsed = discussionResponse.safeParse(result)
    const post = parsed.data?.action === 'post' ? parsed.data : undefined
    const parent = job.context.messages.find((m) => m.id === post?.replyTo)
    const valid =
      parsed.success &&
      (!post ||
        ((post.replyTo === null || parent) &&
          post.mentions.every((id) => id !== job.agentId && job.context.joined.includes(id))))
    const changed = db
      .prepare(`UPDATE discussion_turns SET status=?
      WHERE id=? AND workId=? AND status='pending' AND leaseUntil=? AND leaseUntil>?
      AND decisionId=(SELECT d.id FROM agent_decisions d
        JOIN work_participation p ON d.id=p.decisionId JOIN work w ON w.id=d.workId
        WHERE w.id=? AND w.version=? AND d.workVersion=w.version AND p.status='joined'
          AND d.agentId=? AND d.model=? AND w.state->>'status' NOT IN ('completed','cancelled'))`)
      .run(
        !valid ? 'failed' : post ? 'posted' : 'silent',
        job.id,
        job.workId,
        job.leaseUntil,
        at,
        job.workId,
        job.workVersion,
        job.key,
        job.model,
      )
    if (!changed.changes) return false
    if (!valid || !post) return true
    const id = publish(
      db,
      job.workId,
      job.workVersion,
      at,
      post,
      projectKey(job.context.project),
      job.agentId,
      job.model,
    )
    const targets = new Set(post.mentions)
    if (parent?.agentId && parent.agentId !== job.agentId) targets.add(parent.agentId)
    for (const target of targets) {
      const peer = job.peers[target]
      if (!peer) continue
      // Redirect a pending turn, or allow exactly one extra reply to a peer.
      const pending = db
        .prepare(`UPDATE discussion_turns SET direct=1,triggerId=?
        WHERE workId=? AND decisionId=? AND status='pending'`)
        .run(id, job.workId, peer)
      if (!pending.changes)
        db.prepare(`INSERT INTO discussion_turns(workId,decisionId,triggerId,direct,followup)
          SELECT workId,decisionId,?,1,1 FROM discussion_turns
          WHERE workId=? AND decisionId=? AND followup=0 AND status IN ('posted','silent')
          ON CONFLICT DO NOTHING`).run(id, job.workId, peer)
    }
    return true
  })
}
