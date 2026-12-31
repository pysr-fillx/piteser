import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { WorkConflict } from '../../bot/src/requests.ts'
import { intakePage, intakeQuery, intakeCommand } from '../intake-contract.ts'
import {
  installIntake,
  intakeRows,
  readPolicies,
  readTargets,
  readProjects,
  reviewCount,
  changePolicy,
  reviewIntake,
} from './intake-journal.ts'
import type { IntakeWorker } from './intake-worker.ts'
import { projectReceipts, readJournal, hasTable } from './read.ts'
import { transactJournal, writeJournal } from './local.ts'
import { receiptFields } from './requests.ts'
import type { WorkReviews } from './work.ts'

export function addIntake(
  app: Hono,
  directory: string,
  sample: boolean,
  paired: boolean,
  worker?: IntakeWorker,
  reviews?: WorkReviews,
) {
  const available = paired || sample
  const model = worker?.name ?? null
  app.get('/api/intake/count', (c) => {
    try {
      return c.json({ review: available ? (readJournal(directory, reviewCount) ?? 0) : 0 })
    } catch {
      return c.json({ error: 'Cannot read the intake count.' }, 503)
    }
  })
  app.get('/api/intake/options', (c) => {
    if (!available) return c.body(null, 403)
    try {
      return c.json(
        readJournal(directory, (db) => ({
          targets: readTargets(db),
          projects: readProjects(db, reviews?.models),
        })) ?? {
          targets: [],
          projects: reviews?.models.projects?.map((p) => p.project) ?? [],
        },
      )
    } catch {
      return c.body(null, 503)
    }
  })
  app.get('/api/intake', (c) => {
    const query = intakeQuery.safeParse(c.req.query())
    if (!query.success) return c.json({ error: 'Invalid intake filter.' }, 400)
    const { filter, before, policy } = query.data
    try {
      const data = available
        ? readJournal(directory, (db) => {
            db.exec('BEGIN')
            if (!hasTable(db, 'intake_policies')) return {}
            return {
              policies: readPolicies(db),
              review: reviewCount(db),
              ...intakeRows(db, filter, model, before, policy),
            }
          })
        : undefined
      return c.json(
        intakePage.parse({
          paired,
          sample,
          model,
          policies: [],
          rows: [],
          review: 0,
          next: null,
          ...data,
        }),
      )
    } catch {
      return c.json({ error: 'Could not read intake.' }, 503)
    }
  })
  app.get('/api/intake/:id/events', (c) => {
    if (!available) return c.body(null, 403)
    const id = z.coerce.number().int().positive().safeParse(c.req.param('id'))
    if (!id.success) return c.body(null, 400)
    try {
      const events = readJournal(directory, (db) => {
        if (!hasTable(db, 'intake_decisions')) return []
        return projectReceipts(
          db,
          db
            .prepare(`SELECT ${receiptFields(db)}
          FROM intake_decisions d JOIN events e ON e.seq=d.seq OR e.seq IN (SELECT value FROM json_each(d.related))
          WHERE d.id=? AND NOT(e.source='telegram' AND e.account_id='personal') ORDER BY e.seq DESC`)
            .all(id.data),
        )
      })
      return events?.length ? c.json(events) : c.body(null, 404)
    } catch {
      return c.body(null, 503)
    }
  })
  app.post('/api/intake', bodyLimit({ maxSize: 32768 }), async (c) => {
    if (!available) return c.body(null, 403)
    if (c.req.header('content-type')?.split(';')[0] !== 'application/json') return c.body(null, 415)
    const parsed = intakeCommand.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success)
      return c.json({ error: 'Check the project, sources and instructions.' }, 400)
    const cmd = parsed.data
    try {
      if (cmd.action === 'add') writeJournal(directory, () => undefined)
      transactJournal(directory, (db) => {
        installIntake(db)
        if ('policy' in cmd || 'version' in cmd) changePolicy(db, cmd, model)
        else
          reviewIntake(db, cmd, reviews?.models ?? {}, reviews?.discussionEnabled ?? false, model)
      })
      if (cmd.action === 'apply') {
        reviews?.refresh()
        reviews?.runs?.refresh()
      }
      return c.body(null, 204)
    } catch (error) {
      if (error instanceof WorkConflict) return c.json({ error: error.message }, 409)
      return c.json({ error: 'Could not save this intake change.' }, 503)
    }
  })
}
