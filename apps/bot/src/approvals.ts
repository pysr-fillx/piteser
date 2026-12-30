import { randomUUID } from 'node:crypto'
import { closeSync, constants, fchmodSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Authorize, Resource, RunContext, ToolDefinition } from '@piteser/core/tools'
import { z } from 'zod'
import { repositoryName } from './tools/github.ts'

export const retryTarget = z.strictObject({
  repo: repositoryName,
  runId: z.int().positive(),
  attempt: z.int().positive(),
})
export type RetryTarget = Readonly<z.infer<typeof retryTarget>>
export type RetryApproval = RetryTarget &
  Readonly<{
    id: string
    createdAt: number
    expiresAt: number
    updatedAt: number
    status: 'pending' | 'rejected' | 'expired' | 'denied' | 'executing' | 'submitted' | 'failed'
  }>
type Options = {
  resource: Resource
  context: RunContext
  authorize: Authorize
  execute: (target: RetryTarget, signal: AbortSignal) => Promise<void>
  now?: () => number
}

export class RetryApprovalError extends Error {
  readonly code: 'invalid' | 'denied' | 'missing' | 'conflict'
  constructor(code: RetryApprovalError['code']) {
    super('Retry approval unavailable.')
    this.code = code
  }
}

// Expose metadata for the simulator without registering an executable write tool.
export function retryDefinition(resource: Resource): ToolDefinition {
  return {
    name: 'github_retry_failed',
    description: 'Retry the failed jobs of one approved GitHub workflow attempt.',
    effect: 'write',
    permission: 'github.runs.retry',
    resource,
    parameters: retryTarget.toJSONSchema(),
  }
}

const fields = 'id, repo, runId, attempt, createdAt, expiresAt, updatedAt, status'
const scope = 'connection = ? AND repo = ? AND agent = ?'

// Only the authenticated operator route supplies this context. A decision
// identifies the saved proposal by ID and cannot replace any of its arguments.
export class RetryApprovals {
  private readonly db: DatabaseSync
  private readonly options: Options
  private readonly scope: readonly string[]
  private readonly now: () => number

  constructor(directory: string, options: Options) {
    const { context, resource } = options
    if (
      context.actorId !== 'owner' ||
      context.audience !== 'private' ||
      resource.connection.integration !== 'github' ||
      !repositoryName.safeParse(resource.id).success
    )
      throw new RetryApprovalError('denied')
    this.options = { ...options, context: { ...context }, resource: structuredClone(resource) }
    this.scope = [resource.connection.id, resource.id, context.agentId]
    this.now = options.now ?? Date.now
    const filename = join(directory, 'approvals.sqlite')
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const fd = openSync(
      filename,
      constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
      0o600,
    )
    try {
      fchmodSync(fd, 0o600)
    } finally {
      closeSync(fd)
    }
    this.db = new DatabaseSync(filename, { timeout: 1000 })
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS retries (
          id TEXT PRIMARY KEY,
          connection TEXT NOT NULL,
          repo TEXT NOT NULL,
          agent TEXT NOT NULL,
          runId INTEGER NOT NULL,
          attempt INTEGER NOT NULL,
          createdAt INTEGER NOT NULL,
          expiresAt INTEGER NOT NULL,
          updatedAt INTEGER NOT NULL,
          status TEXT NOT NULL,
          UNIQUE(repo COLLATE NOCASE, runId, attempt)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS pending_retries ON retries(expiresAt) WHERE status='pending';
      `)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private allowed() {
    const { authorize, context, resource } = this.options
    try {
      return authorize(context, retryDefinition(resource)).allowed === true
    } catch {
      return false
    }
  }

  private expire() {
    const now = this.now()
    this.db
      .prepare(`
      UPDATE retries SET status='expired', updatedAt=expiresAt
      WHERE status='pending' AND expiresAt <= ?
    `)
      .run(now)
    return now
  }

  propose(input: unknown): RetryApproval {
    const parsed = retryTarget.safeParse(input)
    if (!parsed.success) throw new RetryApprovalError('invalid')
    const { repo, runId, attempt } = parsed.data
    if (repo !== this.options.resource.id || !this.allowed()) throw new RetryApprovalError('denied')

    const now = this.expire()
    this.db
      .prepare(`
      INSERT INTO retries(id, connection, repo, agent, runId, attempt, createdAt, expiresAt, updatedAt, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending') ON CONFLICT DO NOTHING
    `)
      .run(randomUUID(), ...this.scope, runId, attempt, now, now + 600_000, now)
    const row = this.db
      .prepare(`
      SELECT ${fields} FROM retries WHERE ${scope} AND runId = ? AND attempt = ?
    `)
      .get(...this.scope, runId, attempt)
    // A new connection or agent cannot reopen an already consumed attempt.
    if (!row) throw new RetryApprovalError('conflict')
    return row as RetryApproval
  }

  async decide(
    id: string,
    decision: 'approve' | 'reject',
    signal: AbortSignal,
  ): Promise<RetryApproval> {
    if (!z.uuid().safeParse(id).success || (decision !== 'approve' && decision !== 'reject'))
      throw new RetryApprovalError('invalid')
    signal.throwIfAborted()
    const status = decision === 'reject' ? 'rejected' : this.allowed() ? 'executing' : 'denied'
    const now = this.expire()
    // Commit the single-use claim before crossing the network boundary.
    // An interrupted execution is never automatically retried after restart.
    const row = this.db
      .prepare(`
      UPDATE retries SET status = ?, updatedAt = ?
      WHERE id = ? AND ${scope} AND status='pending' AND expiresAt > ?
      RETURNING ${fields}
    `)
      .get(status, now, id, ...this.scope, now) as RetryApproval | undefined
    if (!row) {
      const found = this.db
        .prepare(`SELECT 1 FROM retries WHERE id = ? AND ${scope}`)
        .get(id, ...this.scope)
      throw new RetryApprovalError(found ? 'conflict' : 'missing')
    }
    if (row.status !== 'executing') return row

    let outcome: 'submitted' | 'failed'
    try {
      // The adapter verifies that GitHub still reports this exact failed attempt.
      const { repo, runId, attempt } = row
      await this.options.execute({ repo, runId, attempt }, signal)
      outcome = 'submitted'
    } catch {
      outcome = 'failed'
    }
    return this.db
      .prepare(`
      UPDATE retries SET status = ?, updatedAt = ? WHERE id = ? RETURNING ${fields}
    `)
      .get(outcome, this.now(), id) as RetryApproval
  }

  recent(limit = 50): RetryApproval[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500)
      throw new RetryApprovalError('invalid')
    this.expire()
    return this.db
      .prepare(`
      SELECT ${fields} FROM retries WHERE ${scope} ORDER BY createdAt DESC, rowid DESC LIMIT ?
    `)
      .all(...this.scope, limit) as RetryApproval[]
  }

  close() {
    this.db.close()
  }
}
