import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import {
  agentsForProject,
  projectKey,
  type DecisionModels,
  type WorkAgentId,
} from '@piteser/core/participation'
import { runCommand, workRun, type RunCommand, type WorkRun } from '@piteser/core/runs'
import { closed, type Work } from '@piteser/core/work'
import { MissingReference, WorkConflict } from '../../bot/src/requests.ts'
import { getWork, priorCommand } from '../../bot/src/work.ts'
import { transactJournal } from './local.ts'
import { hasTable, readJournal } from './read.ts'
import { runInWorktree, runProjects, type RunProject } from './run-worktree.ts'

const pending = "status IN ('queued','running')"
const interrupted = 'The host stopped. Review the worktree before approving another Run.'
const stale = 'Work or participation changed. Approve a new Run to continue.'

function install(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_runs (
      id INTEGER PRIMARY KEY, workId INTEGER NOT NULL, workVersion INTEGER NOT NULL,
      agentId TEXT NOT NULL, decisionId INTEGER NOT NULL REFERENCES agent_decisions(id),
      task TEXT NOT NULL, baseCommit TEXT NOT NULL, worktree TEXT UNIQUE,
      status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','failed','cancelled')),
      createdAt INTEGER NOT NULL, startedAt INTEGER, finishedAt INTEGER, summary TEXT,
      files TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(files)),
      FOREIGN KEY(workId,workVersion) REFERENCES work_history(workId,version)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS work_run_active ON work_runs(workId,agentId) WHERE ${pending};
    CREATE INDEX IF NOT EXISTS work_run_history ON work_runs(workId,id);
    CREATE TABLE IF NOT EXISTS work_run_commands (
      commandId TEXT PRIMARY KEY, workId INTEGER NOT NULL REFERENCES work(id),
      command TEXT NOT NULL CHECK(json_valid(command))
    ) STRICT;
  `)
}

function fromRow(row: Record<string, SQLOutputValue>) {
  return workRun.parse({ ...row, files: JSON.parse(String(row.files)) })
}

// A failed or pending review can leave an earlier membership in place. Only
// the current team's latest join on this exact Work revision authorizes a Run.
function joined(db: DatabaseSync, item: Work, agentId: WorkAgentId, models: DecisionModels) {
  const agent = agentsForProject(item.definition.project, models).find((a) => a.id === agentId)
  if (!agent || closed(item.state.status)) return
  return db
    .prepare(`SELECT d.id FROM work_participation p JOIN agent_decisions d ON p.decisionId=d.id
    WHERE p.workId=? AND p.agentId=? AND p.status='joined' AND d.workVersion=? AND d.action='join'
      AND d.model=? AND d.id=(SELECT max(id) FROM agent_decisions WHERE workId=p.workId AND agentId=p.agentId)`)
    .get(item.id, agent.key, item.version, agent.model ?? agent.decisionModel!.name)?.id
}

type Job = { run: WorkRun; project: RunProject; decisionId: number }
export type RunWorker = ReturnType<typeof runWorker>

export function runWorker(directory: string, env: NodeJS.ProcessEnv, models: DecisionModels) {
  const projects = runProjects(env)
  const target = (item: Work) => projects.get(projectKey(item.definition.project))
  const active = new Map<number, AbortController>()
  let timer: NodeJS.Timeout | undefined
  let ready = false
  let busy = false
  let stopped = false

  function detail(db: DatabaseSync, item: Work) {
    const items = hasTable(db, 'work_runs')
      ? db
          .prepare(
            `SELECT * FROM work_runs WHERE workId=? ORDER BY (${pending}) DESC,id DESC LIMIT 30`,
          )
          .all(item.id)
          .map(fromRow)
      : []
    const baseCommit = stopped ? null : (target(item)?.base ?? null)
    return { enabled: !!baseCommit, baseCommit, items }
  }

  // Never replay an approval across listener restarts. The pinned runner,
  // project mapping or filesystem may have changed while the host was down.
  function interrupt() {
    if (readJournal(directory, (db) => hasTable(db, 'work_runs')))
      transactJournal(directory, (db) => {
        db.prepare(
          `UPDATE work_runs SET status='failed',finishedAt=?,summary=? WHERE ${pending}`,
        ).run(Date.now(), interrupted)
      })
  }

  function start() {
    if (stopped) throw new WorkConflict('The Runs worker has stopped.')
    if (ready) return
    interrupt()
    ready = true
  }

  function save(input: RunCommand) {
    const cmd = runCommand.parse(input)
    start()
    transactJournal(directory, (db) => {
      if (!hasTable(db, 'work')) throw new MissingReference()
      install(db)
      if (priorCommand(db, cmd)) return
      const item = getWork(db, cmd.id)
      if (item.version !== cmd.version)
        throw new WorkConflict('This item changed. Refresh before saving again.')
      if (cmd.action === 'cancel') {
        const changed = db
          .prepare(`UPDATE work_runs SET status='cancelled',finishedAt=?,summary='Cancelled by owner.'
          WHERE id=? AND workId=? AND ${pending}`)
          .run(Date.now(), cmd.runId, item.id)
        if (!changed.changes) throw new WorkConflict('This Run is no longer active here.')
      } else {
        const project = target(item)
        if (!project) throw new WorkConflict('Runs are unavailable for this project.')
        const decisionId = joined(db, item, cmd.agentId, models)
        if (!decisionId) throw new WorkConflict('Choose an agent joined on this Work revision.')
        if (project.base !== cmd.expectedBase || decisionId !== cmd.decisionId)
          throw new WorkConflict(
            'The base commit or agent decision changed. Review the task again.',
          )
        const added = db
          .prepare(`INSERT INTO work_runs(workId,workVersion,agentId,decisionId,task,baseCommit,status,createdAt)
          VALUES(?,?,?,?,?,?,'queued',?) ON CONFLICT DO NOTHING`)
          .run(item.id, item.version, cmd.agentId, decisionId, cmd.task, project.base, Date.now())
        if (!added.changes) throw new WorkConflict('This agent already has an active Run here.')
      }
      db.prepare('INSERT INTO work_run_commands(commandId,workId,command) VALUES(?,?,?)').run(
        cmd.commandId,
        cmd.id,
        JSON.stringify(cmd),
      )
    })
    busy = true
    refresh()
    return cmd.id
  }

  function current(db: DatabaseSync, job: Pick<Job, 'run' | 'decisionId'>) {
    const { id, workId, workVersion, agentId } = job.run
    const item = getWork(db, workId)
    const project = target(item)
    if (
      item.version === workVersion &&
      project?.base === job.run.baseCommit &&
      joined(db, item, agentId, models) === job.decisionId
    )
      return project
    db.prepare(
      `UPDATE work_runs SET status='cancelled',finishedAt=?,summary=? WHERE id=? AND ${pending}`,
    ).run(Date.now(), stale, id)
  }

  async function execute(job: Job, controller: AbortController) {
    const timeout = AbortSignal.timeout(15 * 60_000)
    const signal = AbortSignal.any([controller.signal, timeout])
    const { id } = job.run
    let status = 'failed'
    let summary = 'Could not prepare the Git worktree.'
    let files: string[] = []
    try {
      const result = await runInWorktree(directory, job.project, job.run, signal, (worktree) => {
        summary = 'The runner failed or did not return a valid result.'
        return transactJournal(directory, (db) => {
          if (!current(db, job)) return false
          return !!db
            .prepare("UPDATE work_runs SET worktree=? WHERE id=? AND status='running'")
            .run(worktree, id).changes
        })
      })
      if (!result) return
      summary = result.summary
      files = result.files
      status = 'succeeded'
    } catch {
      if (timeout.aborted) summary = 'The Run exceeded its 15-minute time limit.'
    }
    if (controller.signal.aborted) return
    transactJournal(directory, (db) => {
      if (current(db, job))
        db.prepare(`UPDATE work_runs SET status=?,finishedAt=?,summary=?,files=?
        WHERE id=? AND status='running'`).run(
          status,
          Date.now(),
          summary,
          JSON.stringify(files),
          id,
        )
    })
  }

  // The paired listener owns the queue. Recheck revocations even when they
  // come from another journal writer (for example, a private request update).
  function schedule(db: DatabaseSync) {
    const running = new Set<number>()
    const next: Job[] = []
    for (const row of db.prepare(`SELECT * FROM work_runs WHERE ${pending} ORDER BY id`).all()) {
      const run = fromRow(row)
      const decisionId = Number(row.decisionId)
      const project = current(db, { run, decisionId })
      if (!project) continue
      if (run.status === 'running' && !active.has(run.id)) {
        db.prepare("UPDATE work_runs SET status='failed',finishedAt=?,summary=? WHERE id=?").run(
          Date.now(),
          interrupted,
          run.id,
        )
        continue
      }
      if (run.status === 'running') running.add(run.id)
      else if (active.size + next.length < 2) {
        db.prepare("UPDATE work_runs SET status='running',startedAt=? WHERE id=?").run(
          Date.now(),
          run.id,
        )
        next.push({ run, project, decisionId })
      }
    }
    return { running, next }
  }

  function refresh() {
    clearTimeout(timer)
    if (stopped) return
    try {
      start()
      if (!busy) return
      const { running, next } = transactJournal(directory, schedule)
      for (const [id, controller] of active) if (!running.has(id)) controller.abort()
      for (const job of next) {
        const controller = new AbortController()
        active.set(job.run.id, controller)
        void execute(job, controller)
          .catch(() => {
            /* An unrecorded result is marked interrupted on refresh. */
          })
          .finally(() => {
            active.delete(job.run.id)
            refresh()
          })
      }
      busy = active.size > 0
      if (!busy) return
    } catch {
      for (const controller of active.values()) controller.abort()
    }
    timer = setTimeout(refresh, 1000)
  }

  function stop() {
    stopped = true
    clearTimeout(timer)
    for (const controller of active.values()) controller.abort()
    if (busy) {
      try {
        interrupt()
      } catch {
        // The next listener will mark unfinished Runs interrupted.
      }
    }
  }

  return { detail, save, refresh, stop }
}
