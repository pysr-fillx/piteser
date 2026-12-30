import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { announcementReceipt } from '@piteser/core/releases'
import { slackClassification } from '@piteser/core/operations/classification'
import { canAssess, directAssessment, directReply, type DirectReply } from './delivery.ts'
import { prepareDirectOwners, projectDirectOwner } from './direct-owners.ts'
import { taskCommand, type TaskCommand, type DirectSource } from './task-commands.ts'
import { Files, type FileClaim } from './files.ts'
import { projectResult } from './continuity.ts'
import { prepareTimeline, projectExecution } from './timeline.ts'
import { prepareTurnOwnership, projectTurnOwnership } from './turn-ownership.ts'
import {
  approval,
  bot,
  EventBus,
  projectProfile,
  teamProject,
  latestAssignment,
  discussion,
  discussionSummary,
  inboxRecord,
  workflow,
  schedule,
  question,
  memory,
  slackResearch,
  slackRequest,
  slackRule,
  id,
  task,
  thread,
  threadSummary,
  resultMark,
  followUp,
  type Approval,
  type Bot,
  type Discussion,
  type Task,
  type Memory,
  type Thread,
  type ThreadSummary,
} from '@piteser/core'

export function preview(text: string) {
  return text.replace(/\s+/g, ' ').trim().slice(0, 120).toWellFormed()
}

const memorySettings = z.object({ id: z.literal('automatic'), enabled: z.boolean() })
const memoryReview = z.object({ id: z.literal('history'), through: z.int().positive() })
// Link the saved note and the owner's newer turn without keeping another copy.
const memoryConflict = z.strictObject({
  id,
  revision: z.int().positive(),
  threadId: id,
  turnId: id,
  source: z.enum(['web', 'slack', 'telegram']),
})
const schemas = {
  announcement: announcementReceipt.extend({ id }),
  directReply,
  directAssessment,
  taskCommand,
  followUp,
  schedule,
  memoryConflict,
  project: projectProfile,
  inbox: inboxRecord,
  unread: resultMark,
  workflow,
  question,
  approval,
  bot,
  task,
  memory,
  memorySettings,
  memoryReview,
  thread,
  discussion,
  slackRequest: slackRequest.extend({
    ownerId: id,
    eventId: id.optional(),
    originalText: slackRequest.shape.text.optional(),
  }),
  slackLabels: z.object({
    id,
    senderLabel: slackRequest.shape.senderLabel,
    channelLabel: slackRequest.shape.channelLabel,
    userLabels: z.record(z.string().regex(/^[UW][A-Z0-9]{1,63}$/), z.string().min(1).max(100)),
  }),
  slackWork: z.object({ id }),
  slackClassification,
  slackMonitor: z.strictObject({
    id,
    enabled: z.boolean(),
    grant: id,
    changedAt: z.int().nonnegative(),
    checkedAt: z.int().nonnegative().optional(),
    // Last completely scanned time, independently for each joined channel.
    through: z.record(slackRequest.shape.channelId, z.int().nonnegative()),
    error: z.string().max(240).optional(),
  }),
  slackResearch: slackResearch.extend({ resolved: z.boolean().optional() }),
  slackRule: slackRule.extend({ ownerId: id }),
  slackWorkspace: z.strictObject({
    id,
    teamId: id,
    appId: id,
    ownerId: id,
    enabled: z.boolean(),
    agentSince: z.int().nonnegative().optional(),
    changedAt: z.int(),
    grant: id,
  }),
}
export type SlackMonitorState = z.infer<typeof schemas.slackMonitor>
type Records = {
  announcement: z.infer<typeof schemas.announcement>
  directReply: DirectReply
  directAssessment: z.infer<typeof directAssessment>
  taskCommand: TaskCommand
  followUp: z.infer<typeof followUp>
  schedule: z.infer<typeof schedule>
  memoryConflict: z.infer<typeof memoryConflict>
  project: z.infer<typeof projectProfile>
  inbox: z.infer<typeof inboxRecord>
  unread: z.infer<typeof resultMark>
  workflow: z.infer<typeof workflow>
  question: z.infer<typeof question>
  slackMonitor: SlackMonitorState
  slackResearch: z.infer<typeof schemas.slackResearch>
  slackRequest: z.infer<typeof schemas.slackRequest>
  slackLabels: z.infer<typeof schemas.slackLabels>
  slackWork: z.infer<typeof schemas.slackWork>
  slackClassification: z.infer<typeof slackClassification>
  slackRule: z.infer<typeof schemas.slackRule>
  slackWorkspace: z.infer<typeof schemas.slackWorkspace>
  approval: Approval
  bot: Bot
  task: Task
  memory: Memory
  memorySettings: z.infer<typeof memorySettings>
  memoryReview: z.infer<typeof memoryReview>
  thread: Thread
  discussion: Discussion
}
type Collection = keyof Records

// Each fact carries the next projection. The journal keeps only metadata so
// deleting a chat or forgetting a memory also removes its contents.
export type DomainEvent =
  | {
      type: `announcement.${Records['announcement']['status']}`
      announcement: Records['announcement']
    }
  | { type: `delivery.${DirectReply['status']}`; directReply: DirectReply }
  | { type: 'delivery.assessed'; directAssessment: Records['directAssessment'] }
  | { type: 'followUp.queued' | 'followUp.edited' | 'followUp.held'; followUp: Records['followUp'] }
  | { type: 'followUp.cancelled' | 'followUp.started'; id: string }
  | {
      type: 'schedule.saved' | 'schedule.checked' | 'schedule.retrying'
      schedule: Records['schedule']
    }
  | { type: 'schedule.deleted'; id: string }
  | { type: 'project.updated'; project: Records['project'] }
  | {
      type: 'inbox.snoozed' | 'inbox.restored' | 'inbox.reviewed' | 'inbox.search_closed'
      inbox: Records['inbox']
    }
  | { type: 'result.seen'; id: string }
  | { type: 'workflow.saved'; workflow: Records['workflow'] }
  | { type: 'question.requested' | 'question.answered'; question: Records['question'] }
  | {
      type: 'workflow.deleted' | 'question.withdrawn' | 'question.started' | 'question.expired'
      id: string
    }
  | {
      type:
        | 'slack.research_requested'
        | 'slack.research_completed'
        | 'slack.research_failed'
        | 'slack.resolved'
      slackResearch: Records['slackResearch']
    }
  | {
      type:
        | 'slack.mention_received'
        | 'slack.review_requested'
        | 'slack.decision_requested'
        | 'slack.decided'
        | 'slack.reply_claimed'
        | 'slack.reply_sent'
        | 'slack.reply_failed'
        | 'slack.delivery_unknown'
        | 'slack.delivery_assessed'
        | 'slack.dismissed'
      slackRequest: Records['slackRequest']
    }
  | { type: 'slack.labels_resolved'; slackLabels: Records['slackLabels'] }
  | {
      type: 'slack.classification_started' | 'slack.classification_finished'
      slackClassification: Records['slackClassification']
    }
  | { type: 'slack.delegation_requested'; slackWork: Records['slackWork'] }
  | { type: 'slack.delegated' | 'slack.delegation_skipped'; id: string }
  | { type: 'slack.rule_allowed'; slackRule: Records['slackRule'] }
  | { type: 'slack.workspace_changed'; slackWorkspace: Records['slackWorkspace'] }
  | {
      type: 'slack.monitor_changed' | 'slack.monitor_checked' | 'slack.recovery_checked'
      slackMonitor: Records['slackMonitor']
    }
  | { type: 'slack.rule_revoked'; id: string }
  | { type: 'bot.created' | 'bot.updated'; bot: Bot }
  | { type: 'bot.deleted' | 'task.deleted'; id: string }
  | {
      type: 'task.created'
      task: Task
      origin?: Omit<TaskCommand, 'id'> | undefined
      fromThread?: string | undefined
    }
  | {
      type:
        | 'task.updated'
        | 'task.dependencies_changed'
        | 'task.assigned'
        | 'task.work_requested'
        | 'task.work_started'
        | 'task.stop_requested'
        | 'task.reported'
        | 'task.failed'
        | 'task.cancelled'
      task: Task
    }
  | {
      type: 'memory.saved'
      memory: Memory
      direct?: DirectSource | undefined
      fromThread?: string | undefined
    }
  | { type: 'memory.updated' | 'memory.imported'; memory: Memory; fromThread?: string | undefined }
  | { type: 'memory.automatic_changed'; settings: Records['memorySettings'] }
  | { type: 'memory.history_reviewed'; review: Records['memoryReview'] }
  | { type: 'memory.forgotten'; id: string }
  | { type: 'memory.conflict_detected'; conflict: Records['memoryConflict'] }
  | { type: 'memory.conflict_resolved'; id: string }
  | {
      type: 'approval.requested'
      approval: Approval
      direct?: DirectSource | undefined
      replacementOf?: string
    }
  | {
      type: 'approval.accepted' | 'approval.denied' | 'action.completed' | 'action.failed'
      approval: Approval
    }
  | { type: 'run.started'; thread: Thread; accountKey?: string }
  | {
      type:
        | 'run.stop_requested'
        | 'run.completed'
        | 'run.failed'
        | 'run.cancelled'
        | 'thread.renamed'
        | 'thread.pinned'
      thread: Thread
    }
  | {
      type:
        | 'discussion.created'
        | 'discussion.commented'
        | 'discussion.patch_noted'
        | 'discussion.patch_note_removed'
        | 'discussion.voted'
        | 'discussion.started'
        | 'discussion.turn_claimed'
        | 'discussion.reply_posted'
        | 'discussion.completed'
        | 'discussion.stop_requested'
        | 'discussion.cancelled'
        | 'discussion.failed'
      discussion: Discussion
    }
  | { type: 'approval.deleted' | 'thread.deleted' | 'discussion.deleted'; id: string }

export class AgentError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

export type Notice = {
  revision: number
  type: DomainEvent['type']
  id: string
  runId?: string
  nextTurn?: number
}

export class Store {
  readonly db: DatabaseSync
  readonly files: Files
  private readonly directory: string
  private runtime: DatabaseSync | undefined
  private readonly bus = new EventBus<Notice>()

  constructor(directory: string) {
    this.directory = directory
    if (directory !== ':memory:') mkdirSync(directory, { recursive: true, mode: 0o700 })
    const file = directory === ':memory:' ? directory : join(directory, 'piteser.sqlite')
    this.db = new DatabaseSync(file)
    if (directory !== ':memory:') chmodSync(file, 0o600)
    this.db.exec(`
      PRAGMA secure_delete = ON;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS entities (
        kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, version INTEGER NOT NULL,
        PRIMARY KEY (kind, id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS events (
        revision INTEGER PRIMARY KEY, type TEXT NOT NULL, entity TEXT NOT NULL,
        command TEXT UNIQUE, created INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS pending_classifications (
        run TEXT PRIMARY KEY, receipt TEXT NOT NULL, data TEXT NOT NULL
      ) STRICT;
    `)
    prepareTimeline(this.db)
    prepareTurnOwnership(this.db)
    prepareDirectOwners(this.db)
    this.files = new Files(this.db)
  }

  // A second application could mistake live work for interrupted work during
  // recovery. Hold a separate SQLite lock until exit, leaving pairing CLI
  // connections free to use the data database. The OS releases it on a crash.
  acquireRuntime() {
    if (this.runtime) throw new AgentError('This workspace is already running.', 409)
    if (this.directory === ':memory:') return
    const lock = new DatabaseSync(join(this.directory, 'runtime.sqlite'))
    try {
      lock.exec('BEGIN EXCLUSIVE')
      this.runtime = lock
    } catch {
      lock.close()
      throw new AgentError(
        'This workspace is already running. Connect to the existing app or choose a separate PITESER_DATA_DIR.',
        409,
      )
    }
  }

  get revision() {
    return Number(this.db.prepare('SELECT coalesce(max(revision),0) AS n FROM events').get()?.n)
  }

  // Install defaults as one atomic initial projection. Piteser cannot be
  // removed, so restarting never recreates a specialist the owner deleted.
  seedBots(initial: Bot[]) {
    this.db
      .prepare(`
      INSERT INTO entities(kind, id, data, version)
      SELECT 'bot', json_extract(value, '$.id'), value, 0
      FROM json_each(?) WHERE NOT EXISTS (SELECT 1 FROM entities WHERE kind='bot')
    `)
      .run(JSON.stringify(bot.array().parse(initial)))
  }

  has(requestId: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM events WHERE command=?').get(requestId))
  }

  read<K extends Collection>(kind: K, id: string): Records[K] | undefined {
    const row = this.db.prepare('SELECT data FROM entities WHERE kind=? AND id=?').get(kind, id)
    return row ? this.decode(kind, row.data) : undefined
  }

  list<K extends Collection>(kind: K): Records[K][] {
    return this.db
      .prepare('SELECT data FROM entities WHERE kind=? ORDER BY version DESC')
      .all(kind)
      .map((row) => this.decode(kind, row.data))
  }

  summaries() {
    // Older clients could continue a channel thread privately in the app.
    // The unique command index lets us exclude that turn without reading the
    // conversation in JS or scanning the journal for every thread.
    const rows = this.db
      .prepare(`
      SELECT json_remove(data, '$.turns', '$.latestPrompt') AS summary,
        CASE WHEN data ->> 'source' IN ('slack', 'telegram') AND NOT EXISTS (
          SELECT 1 FROM events
          WHERE command = 'web:' || (e.data ->> '$.turns[#-1].id')
            AND type = 'run.started' AND entity = e.id
        ) THEN data ->> '$.turns[#-1].prompt' END AS prompt
      FROM entities e WHERE kind = 'thread' ORDER BY version DESC
    `)
      .iterate()
    const summaries: ThreadSummary[] = []
    for (const row of rows) {
      const summary = threadSummary.parse(JSON.parse(String(row.summary)))
      if (typeof row.prompt === 'string' && row.prompt) summary.latestPrompt = preview(row.prompt)
      summaries.push(summary)
    }
    return summaries
  }

  discussions(ids?: readonly string[]) {
    return this.db
      .prepare(
        `SELECT json_remove(data, '$.body', '$.comments', '$.attachments', '$.run') AS summary,
          data ->> '$.run.delegation.specialists[0].id' AS firstAgent,
          data ->> '$.run.delegation.specialists[1].id' AS secondAgent,
          data ->> '$.run.delegation.specialists[2].id' AS thirdAgent,
          CASE WHEN data ->> '$.assignment' IS NULL AND data ->> '$.run.delegation' IS NOT NULL THEN data ->> '$.run.id' END AS runId,
          data ->> '$.run.status' AS status, data ->> '$.updatedAt' AS updatedAt
         FROM entities WHERE kind='discussion'
          ${ids ? 'AND id IN (SELECT value FROM json_each(?))' : ''}
          ORDER BY version DESC`,
      )
      .all(...(ids ? [JSON.stringify(ids)] : []))
      .map((row) =>
        discussionSummary.parse({
          ...JSON.parse(String(row.summary)),
          ...(row.runId
            ? {
                assignment: {
                  id: row.runId,
                  status: row.status,
                  ...(row.status === 'completed' ? { historical: true } : {}),
                  updatedAt: row.updatedAt,
                  project: teamProject(
                    [row.firstAgent, row.secondAgent, row.thirdAgent].map(String),
                  ),
                },
              }
            : {}),
        }),
      )
  }

  private decode<K extends Collection>(kind: K, data: unknown): Records[K] {
    if (typeof data !== 'string') throw new Error('Invalid stored data')
    return schemas[kind].parse(JSON.parse(data)) as Records[K]
  }

  subscribe(listener: (event: Notice) => void) {
    return this.bus.subscribe(listener)
  }

  // A command receipt and all facts it produces commit together. Observers only
  // see committed changes. No provider or connector I/O runs in this transaction.
  commit(requestId: string | null, ...facts: (DomainEvent & { files?: FileClaim | undefined })[]) {
    const notices: Notice[] = []
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (requestId && this.has(requestId)) throw new AgentError('Already processed.', 409)
      for (const fact of facts) {
        if (fact.type === 'delivery.assessed' && !canAssess(this, fact.directAssessment))
          throw new AgentError('This reply changed or no longer needs a check.', 409)
        const [kind, entity] = projection(fact)
        const id = typeof entity === 'string' ? entity : entity.id
        if (kind === 'thread' || kind === 'discussion') {
          if (typeof entity === 'string') this.files.deleteEntity(kind, id)
          else if (fact.files) this.files.claim(fact.files, kind, id)
        }
        const at = Date.now()
        const result = this.db
          .prepare('INSERT INTO events(type,entity,command,created) VALUES(?,?,?,?)')
          .run(fact.type, id, notices.length === 0 ? requestId : null, at)
        const revision = Number(result.lastInsertRowid)
        projectResult(this.db, fact, revision)
        projectExecution(this.db, fact, revision, at)
        projectDirectOwner(this.db, fact)
        projectTurnOwnership(this.db, fact, revision)
        if (fact.type === 'slack.classification_finished')
          this.db
            .prepare('DELETE FROM pending_classifications WHERE run=? AND receipt=?')
            .run(fact.slackClassification.runId, id)
        // Project a direct command at the exact creation revision. Never
        // copy private task text or resurrect an old origin on ID reuse.
        if (fact.type === 'task.deleted' || fact.type === 'task.created') {
          this.db.prepare("DELETE FROM entities WHERE kind='taskCommand' AND id=?").run(id)
          if (fact.type === 'task.created' && fact.origin) {
            const origin = taskCommand.parse({ ...fact.origin, id })
            if (
              notices.length ||
              requestId !== origin.source + ':' + origin.requestId ||
              fact.task.project
            )
              throw new AgentError('Invalid task command source.')
            this.db
              .prepare("INSERT INTO entities(kind,id,data,version) VALUES('taskCommand',?,?,?)")
              .run(id, JSON.stringify(origin), revision)
          }
        }
        if (fact.type === 'approval.deleted' || fact.type === 'task.deleted')
          this.db.prepare("DELETE FROM entities WHERE kind='inbox' AND id=?").run(kind + ':' + id)
        if (fact.type === 'thread.deleted') {
          this.db.prepare("DELETE FROM entities WHERE kind='followUp' AND id=?").run(id)
          this.db
            .prepare(
              "DELETE FROM entities WHERE kind IN ('directReply','directAssessment') AND data ->> 'threadId'=?",
            )
            .run(id)
          this.db
            .prepare("DELETE FROM entities WHERE kind='memoryConflict' AND data ->> 'threadId' = ?")
            .run(id)
        }
        if (fact.type === 'memory.forgotten' || fact.type === 'memory.updated')
          this.db.prepare("DELETE FROM entities WHERE kind='memoryConflict' AND id=?").run(id)
        if (typeof entity === 'string') {
          this.db.prepare('DELETE FROM entities WHERE kind=? AND id=?').run(kind, id)
        } else {
          this.db
            .prepare('INSERT OR REPLACE INTO entities(kind,id,data,version) VALUES(?,?,?,?)')
            .run(kind, id, JSON.stringify(schemas[kind].parse(entity)), revision)
        }
        const notice: Notice = { revision, type: fact.type, id }
        if (fact.type === 'task.work_requested' && fact.task.work) notice.runId = fact.task.work.id
        if (
          (fact.type === 'discussion.started' || fact.type === 'discussion.reply_posted') &&
          fact.discussion.run
        ) {
          notice.runId = fact.discussion.run.id
          notice.nextTurn = fact.discussion.run.nextTurn
        }
        notices.push(notice)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    for (const notice of notices) this.bus.publish(notice)
  }
  close() {
    this.bus.clear()
    this.files.close()
    this.db.close()
    this.runtime?.close()
  }
}

function projection(event: DomainEvent): [Collection, Records[Collection] | string] {
  if ('announcement' in event) return ['announcement', event.announcement]
  if ('directReply' in event) return ['directReply', event.directReply]
  if ('directAssessment' in event) return ['directAssessment', event.directAssessment]
  if ('followUp' in event) return ['followUp', event.followUp]
  if (event.type === 'followUp.cancelled' || event.type === 'followUp.started')
    return ['followUp', event.id]
  if ('schedule' in event) return ['schedule', event.schedule]
  if (event.type === 'schedule.deleted') return ['schedule', event.id]
  if ('project' in event) return ['project', event.project]
  if ('inbox' in event) return ['inbox', event.inbox]
  if (event.type === 'result.seen') return ['unread', event.id]
  if ('workflow' in event) return ['workflow', event.workflow]
  if ('question' in event) return ['question', event.question]
  if (event.type === 'workflow.deleted') return ['workflow', event.id]
  if (
    event.type === 'question.withdrawn' ||
    event.type === 'question.started' ||
    event.type === 'question.expired'
  )
    return ['question', event.id]
  if ('slackMonitor' in event) return ['slackMonitor', event.slackMonitor]
  if ('slackWorkspace' in event) return ['slackWorkspace', event.slackWorkspace]
  if ('slackResearch' in event) return ['slackResearch', event.slackResearch]
  if ('slackRequest' in event) return ['slackRequest', event.slackRequest]
  if ('slackClassification' in event) return ['slackClassification', event.slackClassification]
  if ('slackLabels' in event) return ['slackLabels', event.slackLabels]
  if ('slackWork' in event) return ['slackWork', event.slackWork]
  if (event.type === 'slack.delegated' || event.type === 'slack.delegation_skipped')
    return ['slackWork', event.id]
  if ('slackRule' in event) return ['slackRule', event.slackRule]
  if (event.type === 'slack.rule_revoked') return ['slackRule', event.id]
  if ('discussion' in event) {
    const post = event.discussion
    const assignment = latestAssignment(post)
    return ['discussion', assignment ? { ...post, assignment } : post]
  }
  if ('task' in event) return ['task', event.task]
  if ('bot' in event) return ['bot', event.bot]
  switch (event.type) {
    case 'discussion.deleted':
      return ['discussion', event.id]
    case 'bot.deleted':
      return ['bot', event.id]
    case 'task.deleted':
      return ['task', event.id]
    case 'memory.saved':
    case 'memory.imported':
    case 'memory.updated':
      return ['memory', event.memory]
    case 'memory.automatic_changed':
      return ['memorySettings', event.settings]
    case 'memory.history_reviewed':
      return ['memoryReview', event.review]
    case 'memory.forgotten':
      return ['memory', event.id]
    case 'memory.conflict_detected':
      return ['memoryConflict', event.conflict]
    case 'memory.conflict_resolved':
      return ['memoryConflict', event.id]
    case 'approval.requested':
    case 'approval.accepted':
    case 'approval.denied':
    case 'action.completed':
    case 'action.failed':
      return ['approval', event.approval]
    case 'approval.deleted':
      return ['approval', event.id]
    case 'run.stop_requested':
    case 'thread.renamed':
    case 'thread.pinned':
    case 'run.started':
    case 'run.completed':
    case 'run.cancelled':
    case 'run.failed':
      return ['thread', event.thread]
    case 'thread.deleted':
      return ['thread', event.id]
  }
}
