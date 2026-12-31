import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { createHash } from 'node:crypto'
import {
  agentsForProject,
  automaticDecisionModel,
  projectKey,
  type DecisionModels,
  type WorkAgentId,
} from '@piteser/core/participation'
import {
  defaultRunModel,
  maxRunAttempts,
  pullUrl,
  type RunBrief,
  type RunCheck,
  runModel,
  runCommand,
  workRun,
  type RunCommand,
  type WorkRun,
} from '@piteser/core/runs'
import { closed, type Work } from '@piteser/core/work'
import { MissingReference, WorkConflict } from '../../bot/src/requests.ts'
import { getWork, priorCommand, recordRunOutcome } from '../../bot/src/work.ts'
import { transactJournal } from './local.ts'
import { hasTable, readJournal } from './read.ts'
import { runInWorktree, runProjectKey, runProjects, type RunProject } from './run-worktree.ts'
import { publishChanges, PublicationError, type GitHubRequest } from './run-publication.ts'

const pending = "status IN ('queued','running')"
const interrupted = 'The host stopped. Review the worktree before approving another Run.'
const stale = 'The work, participation or host configuration changed.'

function install(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_runs (
      id INTEGER PRIMARY KEY, workId INTEGER NOT NULL, workVersion INTEGER NOT NULL,
      agentId TEXT NOT NULL, decisionId INTEGER NOT NULL REFERENCES agent_decisions(id),
      task TEXT NOT NULL, baseCommit TEXT NOT NULL, model TEXT NOT NULL, worktree TEXT UNIQUE,
      status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','failed','cancelled')),
      createdAt INTEGER NOT NULL, startedAt INTEGER, finishedAt INTEGER, summary TEXT,
      files TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(files)), checks TEXT CHECK(checks IS NULL OR json_valid(checks)),
      FOREIGN KEY(workId,workVersion) REFERENCES work_history(workId,version)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS work_run_active ON work_runs(workId,agentId) WHERE ${pending};
    CREATE INDEX IF NOT EXISTS work_run_history ON work_runs(workId,id);
    CREATE TABLE IF NOT EXISTS work_run_commands (
      commandId TEXT PRIMARY KEY, workId INTEGER NOT NULL REFERENCES work(id),
      command TEXT NOT NULL CHECK(json_valid(command))
    ) STRICT;
  `)
  // Historical Runs did not record a model. Leave them unattributed.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('work_runs') WHERE name='model'").get())
    db.exec('ALTER TABLE work_runs ADD COLUMN model TEXT')
  if (!db.prepare("SELECT 1 FROM pragma_table_info('work_runs') WHERE name='checks'").get())
    db.exec('ALTER TABLE work_runs ADD COLUMN checks TEXT')
  if (!db.prepare("SELECT 1 FROM pragma_table_info('work_runs') WHERE name='pullRequest'").get()) {
    db.exec('ALTER TABLE work_runs ADD COLUMN pullRequest TEXT')
    db.exec('ALTER TABLE work_runs ADD COLUMN publicationPolicy TEXT')
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS automatic_active ON work_runs(workId)
    WHERE checks IS NOT NULL AND ${pending}`)
}

function fromRow(row: Record<string, SQLOutputValue>) {
  return workRun.parse({
    model: null,
    ...row,
    files: JSON.parse(String(row.files)),
    checks: row.checks ? JSON.parse(String(row.checks)) : null,
    pullRequest: row.pullRequest ? JSON.parse(String(row.pullRequest)) : null,
  })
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

type Job = { run: WorkRun; project: RunProject; decisionId: number; brief?: RunBrief }
export type RunWorker = ReturnType<typeof runWorker>

// A restart must never upgrade an old local job into a publishing one or
// redirect a queued change when its approved files or destination change.
function policy(project: RunProject) {
  return project.automation?.pullRequest
    ? createHash('sha256').update(JSON.stringify(project)).digest('hex')
    : null
}

export function runWorker(
  directory: string,
  env: NodeJS.ProcessEnv,
  models: DecisionModels,
  github?: GitHubRequest,
) {
  const projects = runProjects(env)
  const selected = runModel.safeParse(env.PITESER_WORK_RUN_MODEL?.trim() || defaultRunModel)
  if (!selected.success) throw new Error('Check the Work Run model ID.')
  const model = selected.data
  const target = (item: Work) =>
    projects.get(runProjectKey(item.definition.project, item)) ??
    projects.get(runProjectKey(item.definition.project))
  const automatic = [...projects.values()].some((p) => p.automation)
  const discuss = env.PITESER_WORK_DISCUSSION === 'on'
  for (const project of projects.values()) {
    if (
      project.automation &&
      !agentsForProject(project.project, models).some((a) => a.model === automaticDecisionModel)
    )
      throw new Error('Automatic Runs need a Luna agent on the project team.')
  }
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
    const publish = baseCommit && target(item)?.automation?.pullRequest
    return {
      enabled: !!baseCommit,
      automatic: !!baseCommit && !!target(item)?.automation,
      destination: publish
        ? { repository: publish.repository, baseBranch: publish.baseBranch }
        : null,
      baseCommit,
      model: baseCommit ? model : null,
      items,
    }
  }

  function enqueue(
    db: DatabaseSync,
    item: Work,
    project: RunProject,
    agentId: WorkAgentId,
    decisionId: number,
    checks: RunCheck[],
  ) {
    db.prepare(`INSERT INTO work_runs(workId,workVersion,agentId,decisionId,task,baseCommit,model,status,createdAt,checks,publicationPolicy)
      VALUES(?,?,?,?,?,?,?,'queued',?,?,?)`).run(
      item.id,
      item.version,
      agentId,
      decisionId,
      item.definition.title.replaceAll('\0', ' ').trim() || 'W-' + item.id,
      project.base,
      model,
      Date.now(),
      JSON.stringify(checks),
      policy(project),
    )
  }

  // One checkout per outcome, with the first current volunteer in project
  // order as lead. A cancellation is durable for the entire Work revision.
  function discover(db: DatabaseSync) {
    const turns = discuss && hasTable(db, 'discussion_turns')
    const candidates = db
      .prepare(`SELECT w.id FROM work w
      WHERE w.state->>'status' IN ('open','active')
      AND EXISTS(SELECT 1 FROM work_participation p WHERE p.workId=w.id AND p.status='joined')
      AND NOT EXISTS(SELECT 1 FROM agent_decisions d WHERE d.workId=w.id AND d.action='pending')
      ${turns ? "AND NOT EXISTS(SELECT 1 FROM discussion_turns t WHERE t.workId=w.id AND t.status='pending')" : ''}
      AND NOT EXISTS(SELECT 1 FROM work_runs r WHERE r.workId=w.id
        AND ((r.workVersion=w.version AND r.checks IS NOT NULL) OR r.status IN ('queued','running')))
      ORDER BY w.updatedAt,w.id`)
      .all()
    for (const row of candidates) {
      const item = getWork(db, Number(row.id))
      const project = target(item)
      if (!project?.automation) continue
      for (const agent of agentsForProject(item.definition.project, models)) {
        if (agent.model !== automaticDecisionModel) continue
        const decisionId = joined(db, item, agent.id, models)
        if (!decisionId) continue
        enqueue(db, item, project, agent.id, Number(decisionId), [])
        break
      }
    }
  }

  function brief(db: DatabaseSync, item: Work): RunBrief {
    const { objective, acceptanceCriteria, project } = item.definition
    const notes =
      discuss && hasTable(db, 'discussion_messages')
        ? db
            .prepare(`SELECT agentId, text FROM discussion_messages
      WHERE workId=? AND workVersion=? AND sharedProject=? AND agentId IS NOT NULL AND resolvedAt IS NULL
      ORDER BY id DESC LIMIT 6`)
            .all(item.id, item.version, projectKey(project))
            .reverse()
            .map((row) => (String(row.agentId) + ' · ' + String(row.text)).slice(0, 500))
        : []
    return { objective, acceptanceCriteria, notes }
  }

  // Never replay a manual approval. An interrupted automatic Run consumes
  // one attempt and keeps its old tree for inspection. Resume on a fresh tree.
  function recover(db: DatabaseSync, run: WorkRun, decisionId: number, project: RunProject) {
    if (run.pullRequest && run.checks?.at(-1)?.status === 'passed') {
      db.prepare("UPDATE work_runs SET status='queued' WHERE id=?").run(run.id)
      return
    }
    const now = Date.now()
    const feedback = 'The host stopped before verification finished.'
    db.prepare("UPDATE work_runs SET status='failed',finishedAt=?,summary=? WHERE id=?").run(
      now,
      run.checks ? feedback : interrupted,
      run.id,
    )
    if (!run.checks) return
    const item = getWork(db, run.workId)
    const checks: RunCheck[] = [...run.checks, { status: 'retry', feedback }]
    if (checks.length < maxRunAttempts) enqueue(db, item, project, run.agentId, decisionId, checks)
    else recordRunOutcome(db, item, run.id, now, models, feedback)
  }

  function interrupt() {
    if (readJournal(directory, (db) => hasTable(db, 'work_runs')))
      transactJournal(directory, (db) => {
        install(db)
        db.prepare(
          `UPDATE work_runs SET status='failed',finishedAt=?,summary=? WHERE checks IS NULL AND ${pending}`,
        ).run(Date.now(), interrupted)
        for (const row of db.prepare(`SELECT * FROM work_runs WHERE ${pending}`).all()) {
          const run = fromRow(row)
          const decisionId = Number(row.decisionId)
          const project = current(db, { run, decisionId })
          if (!project) continue
          if (run.status === 'running') recover(db, run, decisionId, project)
          busy = true
        }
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
        if (project.automation) throw new WorkConflict('This project starts Runs automatically.')
        const decisionId = joined(db, item, cmd.agentId, models)
        if (!decisionId) throw new WorkConflict('Choose an agent joined on this Work revision.')
        if (
          project.base !== cmd.expectedBase ||
          decisionId !== cmd.decisionId ||
          cmd.expectedModel !== model
        )
          throw new WorkConflict(
            'The base commit, agent decision or Run model changed. Review the task again.',
          )
        const added = db
          .prepare(`INSERT INTO work_runs(workId,workVersion,agentId,decisionId,task,baseCommit,model,status,createdAt)
          VALUES(?,?,?,?,?,?,?,'queued',?) ON CONFLICT DO NOTHING`)
          .run(
            item.id,
            item.version,
            cmd.agentId,
            decisionId,
            cmd.task,
            project.base,
            model,
            Date.now(),
          )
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
    const row = db
      .prepare(`SELECT publicationPolicy FROM work_runs WHERE id=? AND ${pending}`)
      .get(id)
    if (!row) return
    const item = getWork(db, workId)
    const project = target(item)
    if (
      item.version === workVersion &&
      project &&
      project.base === job.run.baseCommit &&
      row.publicationPolicy === policy(project) &&
      job.run.model === model &&
      (!job.run.checks ||
        (project.automation &&
          item.state.status !== 'waiting' &&
          agentsForProject(item.definition.project, models).some(
            (a) => a.id === agentId && a.model === automaticDecisionModel,
          ))) &&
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
    let checks = job.run.checks
    let pullRequest = job.run.pullRequest
    let publishing = false
    try {
      const result = pullRequest
        ? { summary: job.run.summary ?? '', files: job.run.files, checks, changes: undefined }
        : await runInWorktree(
            directory,
            job.project,
            job.run,
            signal,
            (worktree, progress) => {
              checks = progress
              summary = 'The runner failed or did not return a valid result for the approved model.'
              return transactJournal(directory, (db) => {
                if (!current(db, job)) return false
                return !!db
                  .prepare(
                    "UPDATE work_runs SET worktree=?,checks=? WHERE id=? AND status='running'",
                  )
                  .run(worktree, checks ? JSON.stringify(checks) : null, id).changes
              })
            },
            job.brief,
          )
      if (!result) return
      summary = result.summary
      files = result.files
      checks = result.checks
      if (!checks || checks.at(-1)?.status === 'passed') {
        const publish = job.project.automation?.pullRequest
        if (publish) {
          publishing = true
          const verified = checks
          if (verified?.at(-1)?.status !== 'passed') throw new Error('Missing verification.')
          pullRequest = await publishChanges(
            publish,
            job.run,
            result.changes,
            signal,
            (receipt) =>
              transactJournal(directory, (db) => {
                if (!current(db, job)) return false
                // Store the verified commit before exposing a remote branch.
                if (receipt && !pullRequest) {
                  db.prepare(
                    'UPDATE work_runs SET summary=?,files=?,checks=?,pullRequest=? WHERE id=?',
                  ).run(
                    summary,
                    JSON.stringify(files),
                    JSON.stringify(verified),
                    JSON.stringify(receipt),
                    id,
                  )
                  pullRequest = receipt
                }
                return true
              }),
            github,
          )
        }
        status = 'succeeded'
      }
    } catch (error) {
      if (publishing)
        summary =
          error instanceof PublicationError
            ? error.message
            : 'Changes verified. GitHub publication could not be confirmed. Check the agent branch and repository access.'
      else if (timeout.aborted) summary = 'The Run exceeded its 15-minute time limit.'
    }
    if (controller.signal.aborted && !pullRequest?.number) return
    transactJournal(directory, (db) => {
      if (!current(db, job)) {
        // A cancellation can race a successful response. Keep the receipt without completing revoked Work.
        if (pullRequest?.number)
          db.prepare('UPDATE work_runs SET pullRequest=? WHERE id=?').run(
            JSON.stringify(pullRequest),
            id,
          )
        return
      }
      const now = Date.now()
      const changed = db
        .prepare(`UPDATE work_runs SET status=?,finishedAt=?,summary=?,files=?,checks=?,pullRequest=?
        WHERE id=? AND status='running'`)
        .run(
          status,
          now,
          summary,
          JSON.stringify(files),
          checks ? JSON.stringify(checks) : null,
          pullRequest ? JSON.stringify(pullRequest) : null,
          id,
        )
      if (changed.changes && checks) {
        const last = checks.at(-1)
        recordRunOutcome(
          db,
          getWork(db, job.run.workId),
          id,
          now,
          models,
          pullRequest?.number ? 'Draft PR ' + pullUrl(pullRequest) + '\n' + summary : summary,
          status === 'succeeded' && last?.status === 'passed' ? last.evidence : undefined,
        )
      }
    })
  }

  // The paired listener owns the queue. Recheck revocations even when they
  // come from another journal writer (for example, a private request update).
  function schedule(db: DatabaseSync) {
    const running = new Set<number>()
    const next: Job[] = []
    let changed = false
    for (const row of db.prepare(`SELECT * FROM work_runs WHERE ${pending} ORDER BY id`).all()) {
      const run = fromRow(row)
      const decisionId = Number(row.decisionId)
      const project = current(db, { run, decisionId })
      if (!project) {
        changed = true
        continue
      }
      if (run.status === 'running' && !active.has(run.id)) {
        recover(db, run, decisionId, project)
        changed = true
        continue
      }
      if (run.status === 'running') running.add(run.id)
      else if (active.size + next.length < 2) {
        db.prepare("UPDATE work_runs SET status='running',startedAt=? WHERE id=?").run(
          Date.now(),
          run.id,
        )
        next.push({
          run,
          project,
          decisionId,
          ...(run.checks && { brief: brief(db, getWork(db, run.workId)) }),
        })
      }
    }
    return { running, next, changed }
  }

  function refresh(scan = true) {
    clearTimeout(timer)
    if (stopped) return
    try {
      start()
      const look =
        scan && automatic && readJournal(directory, (db) => hasTable(db, 'work_participation'))
      if (!busy && !look) return
      const { running, next, changed } = transactJournal(directory, (db) => {
        if (look) {
          install(db)
          discover(db)
        }
        return schedule(db)
      })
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
      // A revoked or interrupted Run may have held the queue slot for a
      // newer revision. Reconcile it even when no other job will wake us.
      if (changed && automatic) {
        timer = setTimeout(refresh, 0)
        return
      }
      if (!busy) return
    } catch {
      for (const controller of active.values()) controller.abort()
    }
    timer = setTimeout(() => refresh(!busy), 1000)
  }

  function stop() {
    stopped = true
    clearTimeout(timer)
    for (const controller of active.values()) controller.abort()
    if (busy) {
      try {
        interrupt()
      } catch {
        // The next listener will recover the remaining queue.
      }
    }
  }

  return { detail, save, refresh, stop }
}
