import { randomUUID } from 'node:crypto'
import { closeSync, constants, fchmodSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { RunContext } from '@piteser/core/tools'
import { excerpt } from '../tools/text.ts'
import {
  eventIdentity,
  investigationPrompt,
  type AutomationEvent,
  type EventScope,
} from './events.ts'

export type AutomationRule = Readonly<{
  source: AutomationEvent['source']
  serviceId: string
  agentId: string
}>

export type AutomationRecord = AutomationEvent & {
  seq: number
  at: number
  status: 'received' | 'queued' | 'running' | 'completed' | 'failed'
  serviceId: string | null
  agentId: string | null
  runId: string | null
  report: string | null
}
type Investigate = (request: {
  context: RunContext
  event: AutomationEvent
  prompt: string
}) => Promise<string>

const serviceId = 'monitor'
const agentId = 'investigator'

function matchingRule(source: AutomationRule['source'], rules: readonly AutomationRule[]) {
  const matches = rules.filter((rule) => rule.source === source)
  const rule = matches[0]
  if (!rule) return null
  if (matches.length !== 1 || rule.serviceId !== serviceId || rule.agentId !== agentId)
    throw new Error('Invalid automation rule.')
  return rule
}

export class AutomationQueue {
  private readonly db: DatabaseSync

  constructor(directory: string) {
    const file = directory === ':memory:' ? directory : join(directory, 'automation.sqlite')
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
        CREATE TABLE IF NOT EXISTS deliveries (
          seq INTEGER PRIMARY KEY,
          at INTEGER NOT NULL,
          source TEXT NOT NULL,
          identity TEXT NOT NULL,
          eventId TEXT NOT NULL,
          status TEXT NOT NULL,
          serviceId TEXT,
          agentId TEXT,
          runId TEXT UNIQUE,
          report TEXT,
          UNIQUE(source, identity, eventId)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS pending_deliveries ON deliveries(seq) WHERE status = 'queued';
      `)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  record(event: AutomationEvent, rules: readonly AutomationRule[] = []) {
    const rule = matchingRule(event.source, rules)
    // An event received with no rule stays passive even after a redelivery,
    // restart, or later opt-in. The source's original decision is durable.
    const result = this.db
      .prepare(`
      INSERT INTO deliveries(at, source, identity, eventId, status, serviceId, agentId)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source, identity, eventId) DO NOTHING
    `)
      .run(
        Date.now(),
        event.source,
        event.identity,
        event.eventId,
        rule ? 'queued' : 'received',
        rule?.serviceId ?? null,
        rule?.agentId ?? null,
      )
    return result.changes === 1 ? 'stored' : 'duplicate'
  }

  async process(
    scope: EventScope,
    rules: readonly AutomationRule[],
    investigate: Investigate,
    delivery?: AutomationEvent,
  ) {
    const github = matchingRule('github', rules) && eventIdentity('github', scope)
    const aws = matchingRule('aws', rules) && eventIdentity('aws', scope)
    // Claim and commit before calling the model. A crash may leave a visible
    // running record, but a second worker cannot replay its investigation.
    const claim = this.db.prepare(`
      UPDATE deliveries SET status='running', runId=?
      WHERE seq=(
        SELECT seq FROM deliveries WHERE status='queued'
          AND serviceId=? AND agentId=?
          AND ((source='github' AND identity=?) OR (source='aws' AND identity=?))
          AND (? IS NULL OR (source=? AND identity=? AND eventId=?))
        ORDER BY seq LIMIT 1
      )
      RETURNING source, identity, eventId
    `)
    const finish = this.db.prepare(`
      UPDATE deliveries SET status=?, report=? WHERE runId=? AND status='running'
    `)
    let count = 0
    while (count < 20) {
      const runId = randomUUID()
      const event = claim.get(
        runId,
        serviceId,
        agentId,
        github,
        aws,
        delivery?.source ?? null,
        delivery?.source ?? null,
        delivery?.identity ?? null,
        delivery?.eventId ?? null,
      ) as AutomationEvent | undefined
      if (!event) break
      const context: RunContext = {
        runId,
        actorId: serviceId,
        agentId,
        audience: 'private',
      }
      let report: string | null = null
      try {
        const answer = await investigate({ context, event, prompt: investigationPrompt(event) })
        if (answer.trim()) report = excerpt(answer.trim(), 16_384)
      } catch {
        // Provider errors can contain raw tool output or credentials.
      }
      finish.run(report ? 'completed' : 'failed', report, runId)
      count++
      if (delivery) break
    }
    return count
  }

  recent(limit = 50) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500)
      throw new RangeError('Invalid automation limit.')
    return this.db
      .prepare('SELECT * FROM deliveries ORDER BY seq DESC LIMIT ?')
      .all(limit) as AutomationRecord[]
  }

  close() {
    this.db.close()
  }
}
