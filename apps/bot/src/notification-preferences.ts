import { AgentError, type Notice, type Store } from '@piteser/agent'
import {
  nextScheduleAt,
  notificationTiming,
  type NotificationPreferences,
  type NotificationTiming,
  type DigestCategory,
  type DigestSummary,
} from '@piteser/core'

// Keep this list explicit. Reading the Inbox or running the timer itself
// must never be enough to generate another digest.
const categories = new Map<Notice['type'], DigestCategory>([
  ['run.completed', 'replies'],
  ['task.reported', 'tasks'],
  ['discussion.completed', 'board'],
  ['question.requested', 'questions'],
  ['approval.requested', 'approvals'],
  ['slack.review_requested', 'reviews'],
  ['action.completed', 'actions'],
  ['run.failed', 'failures'],
  ['task.failed', 'failures'],
  ['discussion.failed', 'failures'],
  ['action.failed', 'failures'],
  ['slack.research_failed', 'failures'],
  ['slack.reply_failed', 'failures'],
  ['slack.delivery_unknown', 'failures'],
])

function localDate(timeZone: string, now: number) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

export function isQuiet(settings: NotificationTiming | null, now: number) {
  if (!settings?.quiet) return false
  const { start, end } = settings.quiet
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: settings.timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(now)
  return start < end ? time >= start && time < end : time >= start || time < end
}

function nextCheck(settings: NotificationTiming, after: number, lastDay: string | null) {
  if (!settings.digestAt) return null
  const timer = {
    kind: 'time',
    cadence: 'daily',
    weekday: 0,
    at: settings.digestAt,
    timeZone: settings.timeZone,
  } as const
  let next = nextScheduleAt(timer, after)!
  // Editing, switching zones or disabling then re-enabling must not
  // repeat a date. A zone switch can put us two calendar days behind.
  if (lastDay && localDate(settings.timeZone, next) <= lastDay) {
    const floor = Date.parse(lastDay + 'T00:00:00Z') - 86400000
    do {
      next = nextScheduleAt(timer, Math.max(next, floor))!
    } while (localDate(settings.timeZone, next) <= lastDay)
  }
  return next
}

type Row = {
  session: string
  settings: string | null
  since: number
  through: number
  nextAt: number | null
  day: string | null
  last: string | null
  summary: string | null
  failedPushAt: number | null
}

export class DeviceNotifications {
  readonly #store: Store
  constructor(store: Store) {
    this.#store = store
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS notification_preferences (
        session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        settings TEXT, since INTEGER, through INTEGER, nextAt INTEGER,
        day TEXT, last TEXT, summary TEXT, failedPushAt INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS notification_due ON notification_preferences(nextAt);
      -- A crash after a durable claim is ambiguous. Never resend it.
      UPDATE notification_preferences SET summary = json_set(summary,'$.delivery','failed'),
        failedPushAt = json_extract(summary,'$.at') WHERE json_extract(summary,'$.delivery') = 'pending';
    `)
  }

  #row(session: string) {
    return this.#store.db
      .prepare('SELECT * FROM notification_preferences WHERE session=?')
      .get(session) as Row | undefined
  }

  get(session: string): NotificationPreferences {
    const row = this.#row(session)
    return {
      settings: row?.settings ? JSON.parse(row.settings) : null,
      nextAt: row?.nextAt ?? null,
      last: row?.last ? JSON.parse(row.last) : null,
      summary: row?.summary ? JSON.parse(row.summary) : null,
      failedPushAt: row?.failedPushAt ?? null,
    }
  }

  set(session: string, input: unknown) {
    const parsed = notificationTiming.safeParse(input)
    if (!parsed.success) throw new AgentError('Check the quiet hours, local time and time zone.')
    const settings = parsed.data
    const row = this.#row(session)
    const now = Date.now()
    const old: NotificationTiming | null = row?.settings ? JSON.parse(row.settings) : null
    const keep = settings.digestAt && old?.digestAt && row
    const next =
      keep && old.digestAt === settings.digestAt && old.timeZone === settings.timeZone
        ? keep.nextAt
        : nextCheck(settings, now, row?.day ?? null)
    const result = this.#store.db
      .prepare(`
      INSERT INTO notification_preferences(session, settings, since, through, nextAt, last, summary)
      SELECT id,?,?,?,?,?,? FROM sessions WHERE id=? AND expires>?
      ON CONFLICT(session) DO UPDATE SET settings=excluded.settings, since=excluded.since,
      through=excluded.through, nextAt=excluded.nextAt, last=excluded.last, summary=excluded.summary
    `)
      .run(
        JSON.stringify(settings),
        keep ? keep.since : now,
        keep ? keep.through : this.#store.revision,
        next,
        keep ? keep.last : null,
        keep ? keep.summary : null,
        session,
        now,
      )
    if (!result.changes) throw new AgentError('Session expired.', 401)
    return this.get(session)
  }

  // The row ID changes on renewal. A late response must not mark a new
  // subscription as broken or erase a newer failure.
  recordDelivery(id: number, ok: boolean) {
    const { db } = this.#store
    if (ok)
      db.prepare(`
      UPDATE notification_preferences SET failedPushAt=NULL
      WHERE session=(SELECT session FROM push_subscriptions WHERE id=?)
    `).run(id)
    else
      db.prepare(`
      INSERT INTO notification_preferences(session,failedPushAt)
      SELECT session,? FROM push_subscriptions WHERE id=?
      ON CONFLICT(session) DO UPDATE SET failedPushAt=excluded.failedPushAt
    `).run(Date.now(), id)
  }

  finishDigest(session: string, at: number, accepted: boolean) {
    this.#store.db
      .prepare(`
      UPDATE notification_preferences SET summary=json_set(summary,'$.delivery',?)
      WHERE session=? AND json_extract(summary,'$.at')=?
    `)
      .run(accepted ? 'accepted' : 'failed', session, at)
  }

  #counts(from: number, through: number) {
    const counts: DigestSummary['counts'] = {}
    // Group only event metadata. No prompts, titles, recipients or IDs.
    const rows = this.#store.db
      .prepare(`
      SELECT type, count(*) AS total FROM events WHERE revision>? AND revision<=? GROUP BY type
    `)
      .all(from, through)
    for (const row of rows) {
      const key = categories.get(row.type as Notice['type'])
      if (key) counts[key] = (counts[key] ?? 0) + Number(row.total)
    }
    return counts
  }

  prepare(now: number) {
    const { db } = this.#store
    const due = db
      .prepare(`
      SELECT p.*, s.id AS subscription FROM notification_preferences p
      JOIN sessions a ON p.session=a.id AND a.expires>?
      LEFT JOIN push_subscriptions s ON s.session=a.id AND (s.expires IS NULL OR s.expires>?)
      WHERE p.nextAt<=?
    `)
      .all(now, now, now) as (Row & { subscription: number | null })[]
    const deliveries: string[] = []
    for (const row of due) {
      const settings = notificationTiming.parse(JSON.parse(row.settings!))
      const day = localDate(settings.timeZone, now)
      // When the host starts before this morning's check, wait for it.
      // Otherwise collapse all missed checks into one for today's date.
      if (localDate(settings.timeZone, row.nextAt!) !== day) {
        let today = nextCheck(settings, now - 2 * 86400000, row.day)
        while (today && localDate(settings.timeZone, today) < day)
          today = nextCheck(settings, today, row.day)
        if (today && today > now) {
          db.prepare(
            'UPDATE notification_preferences SET nextAt=? WHERE session=? AND nextAt=?',
          ).run(today, row.session, row.nextAt)
          continue
        }
      }
      const next = nextCheck(settings, now, day)
      const through = this.#store.revision
      try {
        const counts = this.#counts(row.through, through)
        const changed = Object.keys(counts).length > 0
        const delivery =
          row.subscription === null ? 'app' : isQuiet(settings, now) ? 'quiet' : 'pending'
        const summary: DigestSummary | null = changed
          ? { from: row.since, at: now, counts, delivery }
          : null
        // Atomically advance the cursor and claim the date before touching push.
        const claimed = db
          .prepare(`
          UPDATE notification_preferences SET since=?,through=?,nextAt=?,day=?,last=?,summary=?
          WHERE session=? AND nextAt=? AND (day IS NULL OR day<?)
        `)
          .run(
            now,
            through,
            next,
            day,
            JSON.stringify({ at: now, outcome: changed ? 'ready' : 'unchanged' }),
            summary && JSON.stringify(summary),
            row.session,
            row.nextAt,
            day,
          )
        if (claimed.changes && summary?.delivery === 'pending') deliveries.push(row.session)
      } catch {
        // Keep the old cursor so a failed check loses no changes.
        db.prepare(`
          UPDATE notification_preferences SET day=?,last=?,nextAt=? WHERE session=? AND nextAt=?
        `).run(day, JSON.stringify({ at: now, outcome: 'failed' }), next, row.session, row.nextAt)
      }
    }
    return deliveries
  }
}
