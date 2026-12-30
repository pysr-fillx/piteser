import type { DatabaseSync } from 'node:sqlite'
import {
  timelineRun,
  tokenUsage,
  type ChatContext,
  type ModelCall,
  type TimelinePage,
  type TimelineRun,
} from '@piteser/core'
import type { Models } from './index.ts'
import type { DomainEvent } from './store.ts'

export function prepareTimeline(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS execution (
      revision INTEGER PRIMARY KEY, kind TEXT NOT NULL, target TEXT NOT NULL,
      run TEXT NOT NULL, data TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS execution_run ON execution(kind, run);
    CREATE INDEX IF NOT EXISTS execution_target ON execution(kind, target);
  `)
}

type Kind = TimelineRun['kind']
function read(db: DatabaseSync, kind: Kind, run: string, target?: string) {
  const row = db
    .prepare(`
    SELECT data FROM execution WHERE kind=? AND run=? AND (? IS NULL OR target=?)
    ORDER BY revision DESC LIMIT 1
  `)
    .get(kind, run, target ?? null, target ?? null)
  if (row) return timelineRun.parse(JSON.parse(String(row.data)))
}

function save(db: DatabaseSync, span: TimelineRun) {
  db.prepare('UPDATE execution SET data=? WHERE revision=?').run(
    JSON.stringify(span),
    span.revision,
  )
}

// Project starts and outcomes in the same transaction as the original event.
// A start revision disambiguates channel runs that use the same client run ID.
// Never copy a prompt, title, tool output, workspace, file or model reply here.
export function projectExecution(
  db: DatabaseSync,
  fact: DomainEvent,
  revision: number,
  at: number,
) {
  function start(kind: Kind, id: string, runId: string) {
    const run: TimelineRun = {
      revision,
      kind,
      id,
      runId,
      status: 'running',
      startedAt: at,
      calls: [],
    }
    db.prepare('INSERT INTO execution VALUES(?,?,?,?,?)').run(
      revision,
      kind,
      id,
      runId,
      JSON.stringify(run),
    )
  }
  function finish(
    kind: Kind,
    target: string,
    runId: string,
    status: 'completed' | 'failed' | 'cancelled',
  ) {
    const run = read(db, kind, runId, target)
    if (!run || run.status !== 'running') return
    for (const call of run.calls) if (call.status === 'running') call.status = 'interrupted'
    save(db, { ...run, status, finishedAt: at })
  }
  switch (fact.type) {
    case 'thread.deleted':
    case 'task.deleted':
    case 'discussion.deleted':
      db.prepare('DELETE FROM execution WHERE kind=? AND target=?').run(
        fact.type.split('.')[0]!,
        fact.id,
      )
      return
    case 'run.started':
    case 'run.completed':
    case 'run.failed':
    case 'run.cancelled': {
      const turn = fact.thread.turns.at(-1)
      if (!turn) return
      if (fact.type === 'run.started') start('thread', fact.thread.id, turn.id)
      else if (turn.status !== 'running') finish('thread', fact.thread.id, turn.id, turn.status)
      return
    }
    case 'discussion.started':
    case 'discussion.completed':
    case 'discussion.failed':
    case 'discussion.cancelled': {
      const { run, id } = fact.discussion
      if (!run) return
      if (fact.type === 'discussion.started') start('discussion', id, run.id)
      else if (run.status !== 'running' && run.status !== 'stopping')
        finish('discussion', id, run.id, run.status)
      return
    }
    case 'task.work_requested':
    case 'task.reported':
    case 'task.failed':
    case 'task.cancelled': {
      const { work, id } = fact.task
      if (!work) return
      if (fact.type === 'task.work_requested') start('task', id, work.id)
      else if (work.status !== 'running' && work.status !== 'stopping')
        finish('task', id, work.id, work.status)
    }
  }
}

function current(db: DatabaseSync, input: ChatContext) {
  if (input.discussion) {
    // A patch repair is a separate call in the same discussion run.
    if (!input.threadId.startsWith('discussion:')) return
    return read(db, 'discussion', input.threadId.slice('discussion:'.length))
  }
  return input.assignment
    ? read(db, 'task', input.runId, input.assignment.taskId)
    : read(db, 'thread', input.runId, input.threadId)
}

export function withTimeline(models: Models, db: DatabaseSync): Models {
  return {
    providers: () => models.providers(),
    async *generate(input, signal) {
      const run = current(db, input)
      if (!run || run.status !== 'running') {
        yield* models.generate(input, signal)
        return
      }
      const call: ModelCall = {
        ...(input.bot ? { botId: input.bot.id } : {}),
        provider: input.selection.provider,
        model: input.selection.model,
        startedAt: Date.now(),
        status: 'running',
        evidence: {
          history: input.history.length,
          files: input.attachments?.length ?? 0,
          tasks: input.tasks.length,
          memories: input.memories.length,
          project: !!input.projectContext,
          projectBrief: !!input.projectBrief,
          patch: !!input.patchRequest,
          slack: input.slackDelivery?.status,
        },
      }
      run.calls.push(call)
      save(db, run)
      try {
        yield* models.generate(input, signal, (usage) => {
          const parsed = tokenUsage.safeParse(usage)
          if (parsed.success) call.usage = parsed.data
        })
        call.status = 'completed'
      } catch (error) {
        call.status =
          signal.aborted && signal.reason?.name !== 'TimeoutError' ? 'cancelled' : 'failed'
        throw error
      } finally {
        if (call.status === 'running') call.status = 'interrupted'
        call.finishedAt = Date.now()
        // Never resurrect a deleted target or replace an interrupted outcome.
        if (db.isOpen && current(db, input)?.status === 'running') save(db, run)
      }
    },
  }
}

export function readTimeline(
  db: DatabaseSync,
  hidden: Record<Kind, ReadonlySet<string>>,
  before?: number,
): TimelinePage {
  // Filter before pagination so a page of hidden calls cannot suppress
  // older visible work. IDs can coincide across different kinds of work.
  const rows = db
    .prepare(`
      SELECT data FROM execution WHERE revision < ?
        AND (kind != 'thread' OR target NOT IN (SELECT value FROM json_each(?)))
        AND (kind != 'task' OR target NOT IN (SELECT value FROM json_each(?)))
        AND (kind != 'discussion' OR target NOT IN (SELECT value FROM json_each(?)))
      ORDER BY revision DESC LIMIT 31
    `)
    .all(
      before ?? Number.MAX_SAFE_INTEGER,
      JSON.stringify([...hidden.thread]),
      JSON.stringify([...hidden.task]),
      JSON.stringify([...hidden.discussion]),
    )
  const runs = rows.slice(0, 30).map(({ data }) => timelineRun.parse(JSON.parse(String(data))))
  return rows.length > 30 ? { runs, next: runs.at(-1)!.revision } : { runs }
}
