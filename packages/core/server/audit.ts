import { closeSync, constants, fchmodSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import type { Resource, RunContext, ToolResult } from '../src/tools.ts'

type AuditRecord = RunContext & {
  tool: string
  permission: string
  resource: Resource | null
  outcome: 'allowed' | Extract<ToolResult, { ok: false }>['error']
}

export type AuditEntry = AuditRecord & { seq: number; at: number }

// Audit metadata has its own lifetime. Never mirror prompts, arguments,
// outputs, credentials or exception messages into the event journal.
export class ToolAudit {
  private readonly db: DatabaseSync
  private readonly insert: StatementSync

  constructor(directory: string) {
    const file = directory === ':memory:' ? directory : join(directory, 'tool-audit.sqlite')
    if (directory !== ':memory:') {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      const fd = openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600)
      try {
        fchmodSync(fd, 0o600)
      } finally {
        closeSync(fd)
      }
    }
    this.db = new DatabaseSync(file)
    try {
      this.db.exec(`
        PRAGMA busy_timeout = 1000;
        CREATE TABLE IF NOT EXISTS tool_calls (
          seq INTEGER PRIMARY KEY,
          at INTEGER NOT NULL,
          runId TEXT NOT NULL,
          actorId TEXT NOT NULL,
          agentId TEXT NOT NULL,
          audience TEXT NOT NULL,
          tool TEXT NOT NULL,
          permission TEXT NOT NULL,
          resource TEXT NOT NULL CHECK (json_valid(resource)),
          outcome TEXT NOT NULL
        ) STRICT;
      `)
      this.insert = this.db.prepare(`
        INSERT INTO tool_calls(at, runId, actorId, agentId, audience, tool, permission, resource, outcome)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  append(record: AuditRecord) {
    const { resource } = record
    const target = resource && {
      id: resource.id,
      connection: { id: resource.connection.id, integration: resource.connection.integration },
    }
    this.insert.run(
      Date.now(),
      record.runId,
      record.actorId,
      record.agentId,
      record.audience,
      record.tool,
      record.permission,
      JSON.stringify(target),
      record.outcome,
    )
  }

  recent(limit = 50): AuditEntry[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500)
      throw new RangeError('Invalid audit limit')
    return this.db
      .prepare('SELECT * FROM tool_calls ORDER BY seq DESC LIMIT ?')
      .all(limit)
      .map((row) => ({ ...row, resource: JSON.parse(String(row.resource)) }) as AuditEntry)
  }

  close() {
    this.db.close()
  }
}
