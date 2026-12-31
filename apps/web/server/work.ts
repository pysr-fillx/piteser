import type { DatabaseSync } from 'node:sqlite'
import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { workCommand } from '@piteser/core/work'
import { discussionCommand } from '@piteser/core/discussion'
import { runCommand } from '@piteser/core/runs'
import {
  agentsForProject,
  participationCommand,
  type DecisionModels,
} from '@piteser/core/participation'
import { requestCommand } from '@piteser/core/request'
import type { EventStore } from '../../bot/src/store.ts'
import { readDiscussion } from '../../bot/src/discussion.ts'
import { getWork } from '../../bot/src/work.ts'
import {
  requestFromRow,
  legacyRequests,
  MissingReference,
  WorkConflict,
} from '../../bot/src/requests.ts'
import { receiptFields, requestInfo, requests } from './requests.ts'
import type { Snapshot } from '../contract.ts'
import { workDetail, workList, workQuery, requestQuery } from '../work-contract.ts'
import { writeJournal } from './local.ts'
import { hasTable, projectReceipts, readJournal } from './read.ts'
import { assignment, readWorkDirectory } from './work-agents.ts'
import type { IntakeWorker } from './intake-worker.ts'
import type { RunWorker } from './runs.ts'

const joinOrigin = 'e.source=s.source AND e.account_id=s.accountId AND e.event_id=s.eventId'
// Direct evidence/context and current request assignments are independent.
// Group by receipt so two requests from one message produce one source.
const origins = `SELECT workId,source,accountId,eventId,id,role,linkedAt,NULL AS requestId FROM work_sources
    WHERE removedAt IS NULL AND role!='request'
  UNION ALL SELECT workId,source,accountId,eventId,NULL,NULL,NULL,id FROM work_requests WHERE workId IS NOT NULL`
const counts = { all: 0, open: 0, active: 0, waiting: 0, completed: 0, cancelled: 0, followup: 0 }
function list(
  db: DatabaseSync,
  query: z.infer<typeof workQuery>,
  sample: boolean,
  models: DecisionModels,
) {
  const params: (number | string)[] = []
  const where: string[] = []
  if (query.event) {
    where.push(`w.id IN (SELECT s.workId FROM events e JOIN origins s ON ${joinOrigin}
      WHERE e.seq=?)`)
    params.push(query.event)
  }
  if (query.q) {
    where.push(`(lower('W-'||w.id)=lower(?) OR
      EXISTS (SELECT 1 FROM json_tree(w.definition) WHERE type='text' AND instr(lower(value),lower(?))) OR
      EXISTS (SELECT 1 FROM work_requests r WHERE r.workId=w.id AND
        (instr(lower(r.description),lower(?)) OR instr(lower(r.expectedResponse),lower(?)) OR lower('R-'||r.id)=lower(?))))`)
    params.push(query.q, query.q, query.q, query.q, query.q)
  }
  // Fulfillment and completion have independent filters. A closed outcome
  // with an outstanding request still appears under Follow-up.
  const joined = hasTable(db, 'work_participation')
    ? "(SELECT json_group_array(agentId) FROM work_participation p WHERE p.workId=w.id AND p.status='joined')"
    : "'[]'"
  const base = `WITH origins AS (${origins}), items AS (
    SELECT w.id,w.version,w.updatedAt,${joined} AS joined,w.state->>'status' AS status,
      w.definition->>'title' AS title,w.definition->>'priority' AS priority,
      w.definition->>'project' AS project,
      (SELECT json_group_array(DISTINCT s.source) FROM origins s WHERE s.workId=w.id) AS sources,
      count(r.id) AS requests,count(r.id) FILTER (WHERE r.status='accepted') AS pending
    FROM work w LEFT JOIN work_requests r ON r.workId=w.id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    GROUP BY w.id
  )`
  const followup = "(status IN ('completed','cancelled') AND pending>0)"
  const totals = { ...counts }
  for (const group of db
    .prepare(
      base +
        ` SELECT status,count(*) AS n, sum(${followup}) AS followup FROM items GROUP BY status`,
    )
    .all(...params)) {
    totals[group.status as keyof typeof counts] = Number(group.n)
    totals.all += Number(group.n)
    totals.followup += Number(group.followup)
  }
  const { filter, offset } = query
  const whereStatus = filter === 'all' ? '1' : filter === 'followup' ? followup : 'status=?'
  if (whereStatus === 'status=?') params.push(filter)
  const rows = db
    .prepare(
      base +
        ` SELECT * FROM items WHERE ${whereStatus} ORDER BY updatedAt DESC,id DESC LIMIT 40 OFFSET ?`,
    )
    .all(...params, offset)
    .map((r) => {
      // Changing the host's team configuration does not create a new Work revision.
      // Count the same agent identities the inspector can currently display.
      const active = new Set<string>(JSON.parse(String(r.joined)))
      const team = agentsForProject(typeof r.project === 'string' ? r.project : undefined, models)
      return {
        ...r,
        joined: team.filter((agent) => active.has(agent.key)).length,
        sources: JSON.parse(String(r.sources)),
      }
    })
  return workList.parse({
    now: Date.now(),
    sample,
    counts: totals,
    rows,
    next: offset + rows.length < totals[filter] ? offset + rows.length : null,
  })
}

function agentDetails(
  db: DatabaseSync,
  workId: number,
  projectName: string | undefined,
  models: DecisionModels,
) {
  const installed = hasTable(db, 'agent_decisions')
  return agentsForProject(projectName, models).map((agent) => {
    const { id, key, name, instructions } = agent
    return {
      id,
      name,
      instructions,
      ...assignment(agent),
      participation: installed
        ? (db
            .prepare('SELECT status,since FROM work_participation WHERE workId=? AND agentId=?')
            .get(workId, key) ?? null)
        : null,
      history: installed
        ? db
            .prepare(`SELECT id,workVersion,at,model,action,reason,trigger FROM agent_decisions
        WHERE workId=? AND agentId=? ORDER BY id DESC LIMIT 12`)
            .all(workId, key)
        : [],
    }
  })
}

function detail(db: DatabaseSync, id: number, sample: Snapshot['sample'], reviews?: WorkReviews) {
  const models = reviews?.models ?? {}
  const item = getWork(db, id)
  // A request may have left this item and returned. Its current assignment
  // starts one revision after its last different (or null) workId.
  const rows = db
    .prepare(`
    WITH origins AS (${origins})
    SELECT max(s.id) AS linkId,coalesce(max(s.role),'request') AS role,
      min(coalesce(s.linkedAt,assigned.snapshot->>'updatedAt')) AS linkedAt,${receiptFields(db)}
    FROM origins s JOIN events e ON ${joinOrigin}
    LEFT JOIN request_history assigned ON assigned.requestId=s.requestId AND assigned.version=(
      SELECT coalesce(max(h.version),0)+1 FROM request_history h
      WHERE h.requestId=s.requestId AND h.snapshot->>'workId' IS NOT s.workId
    )
    WHERE s.workId=? GROUP BY e.seq ORDER BY linkedAt, e.seq`)
    .all(id)
  const events = projectReceipts(db, rows)
  const sources = rows.map((row, index) => ({
    id: row.linkId,
    role: row.role,
    linkedAt: row.linkedAt,
    event: events[index],
  }))
  const assigned = db
    .prepare('SELECT * FROM work_requests WHERE workId=? ORDER BY id')
    .all(id)
    .map(requestFromRow)
  const history = db
    .prepare(`
    SELECT h.version,h.at,h.note,coalesce(h.command->>'$.state.summary',h.command->>'$.state.reason',
      h.command->>'$.definition.title',h.command->>'$.link.description',h.command->>'$.description',r.snapshot->>'description') AS detail,
      h.command->>'$.state.evidence' AS evidence
    FROM work_history h LEFT JOIN request_history r ON r.requestId=h.command->>'$.requestId' AND r.version=1
    WHERE h.workId=? ORDER BY h.version DESC
  `)
    .all(id)
  return workDetail.parse({
    item,
    sample,
    sources,
    requests: assigned,
    history,
    agents: agentDetails(db, id, item.definition.project, models),
    discussion: readDiscussion(db, item, models, reviews?.discussionEnabled ?? false),
    runs: reviews?.runs?.detail(db, item) ?? {
      enabled: false,
      automatic: false,
      destination: null,
      baseCommit: null,
      model: null,
      items: [],
    },
  })
}

export type WorkReviews = {
  models: DecisionModels
  discussionEnabled?: boolean
  runs?: RunWorker
  intake?: IntakeWorker
  refresh: () => void
}

// Registered behind the same session and origin checks as the journal.
export function addWork(
  app: Hono,
  directory: string,
  sample: Snapshot['sample'],
  reviews?: WorkReviews,
) {
  const models = reviews?.models ?? {}
  const discuss = reviews?.discussionEnabled ?? false
  // Upgrade only journals that already have the previous Work schema.
  // Empty and ingestion-only journals stay untouched on a dashboard read.
  if (directory !== ':memory:' && readJournal(directory, legacyRequests))
    writeJournal(directory, () => undefined)
  function read<T>(fn: (db: DatabaseSync) => T) {
    return readJournal(directory, (db) => {
      db.exec('BEGIN')
      const value = hasTable(db, 'work') ? fn(db) : undefined
      db.exec('COMMIT')
      return value
    })
  }
  app.get('/api/work', (c) => {
    const query = workQuery.safeParse(c.req.query())
    if (!query.success) return c.json({ error: 'Invalid work filter.' }, 400)
    try {
      return c.json(
        read((db) => list(db, query.data, !!sample, models)) ?? {
          now: Date.now(),
          sample: !!sample,
          counts,
          rows: [],
          next: null,
        },
      )
    } catch {
      return c.json({ error: 'Could not read work.' }, 503)
    }
  })
  app.get('/api/work/agents', (c) => {
    const roster = (db?: DatabaseSync) => readWorkDirectory(db, models, discuss, !!sample)
    try {
      return c.json(read(roster) ?? roster())
    } catch {
      return c.json({ error: 'Could not read Work agents.' }, 503)
    }
  })
  app.get('/api/work/:id', (c) => {
    const id = z.coerce.number().int().positive().safeParse(c.req.param('id'))
    if (!id.success) return c.json({ error: 'Invalid work ID.' }, 400)
    try {
      const result = read((db) => detail(db, id.data, sample, reviews))
      if (result) return c.json(result)
    } catch (error) {
      if (!(error instanceof MissingReference))
        return c.json({ error: 'Could not read work.' }, 503)
    }
    return c.json({ error: 'Work item not found.' }, 404)
  })
  app.get('/api/requests', (c) => {
    const query = requestQuery.safeParse(c.req.query())
    if (!query.success) return c.json({ error: 'Invalid request filter.' }, 400)
    try {
      return c.json(
        read((db) => requests(db, query.data, sample)) ?? requests(undefined, query.data, sample),
      )
    } catch {
      return c.json({ error: 'Could not read requests.' }, 503)
    }
  })
  app.get('/api/requests/:id', (c) => {
    const id = z.coerce.number().int().positive().safeParse(c.req.param('id'))
    if (!id.success) return c.json({ error: 'Invalid request ID.' }, 400)
    try {
      const result = read((db) => requestInfo(db, id.data, sample, !!sample || !!reviews))
      if (result) return c.json(result)
    } catch (error) {
      if (!(error instanceof MissingReference))
        return c.json({ error: 'Could not read this request.' }, 503)
    }
    return c.json({ error: 'Request not found.' }, 404)
  })
  function save(apply: (store: EventStore) => number) {
    const id = writeJournal(directory, apply)
    reviews?.refresh()
    reviews?.runs?.refresh()
    return { id }
  }
  for (const path of [
    '/api/work',
    '/api/requests',
    '/api/participation',
    '/api/discussion',
    '/api/runs',
  ])
    app.post(path, bodyLimit({ maxSize: 98_304 }), async (c) => {
      if (c.req.header('content-type')?.split(';')[0] !== 'application/json')
        return c.body(null, 415)
      const body: unknown = await c.req.json().catch(() => null)
      try {
        if (path === '/api/runs') {
          if (!reviews?.runs) return c.json({ error: 'Runs require a paired host.' }, 403)
          const parsed = runCommand.safeParse(body)
          if (!parsed.success) return c.json({ error: 'Check the run and approval details.' }, 400)
          return c.json({ id: reviews.runs.save(parsed.data) })
        }
        if (path === '/api/discussion') {
          const parsed = discussionCommand.safeParse(body)
          if (!parsed.success)
            return c.json({ error: 'Check the message and discussion details.' }, 400)
          return c.json(save((store) => store.saveDiscussion(parsed.data, models, discuss)))
        }
        if (path === '/api/participation') {
          const parsed = participationCommand.safeParse(body)
          if (!parsed.success) return c.json({ error: 'Check the agent and work details.' }, 400)
          return c.json(save((store) => store.saveParticipation(parsed.data, models, discuss)))
        }
        if (path === '/api/requests') {
          const parsed = requestCommand.safeParse(body)
          if (!parsed.success) return c.json({ error: 'Check the request details.' }, 400)
          return c.json(save((store) => store.saveRequest(parsed.data, models, discuss)))
        }
        const parsed = workCommand.safeParse(body)
        if (!parsed.success) return c.json({ error: 'Check the work details.' }, 400)
        return c.json(save((store) => store.saveWork(parsed.data, models, discuss)))
      } catch (error) {
        if (error instanceof MissingReference)
          return c.json({ error: 'The item or source is unavailable.' }, 404)
        if (error instanceof WorkConflict) return c.json({ error: error.message }, 409)
        return c.json({ error: 'Could not save the change.' }, 503)
      }
    })
}
