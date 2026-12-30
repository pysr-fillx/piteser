import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  checkSequence,
  EventBus,
  nextScheduleAt,
  scheduleZone,
  type Schedule,
  type ScheduleCommand,
} from '@piteser/core'
import { AgentError, type DomainEvent, type Store } from './store.ts'
import type { Workflows } from './workflows.ts'
import type { PrivateRuns } from './private-schedules.ts'

type Run = Schedule['history'][number]
type Retry = NonNullable<Schedule['retry']>
type TriggerEvent = { revision: number; created: number; many: boolean }
type HiddenTriggers = (kind: keyof HiddenSources) => ReadonlySet<string>
type HiddenSources = Partial<Record<'task' | 'discussion', string>>

function category(error: unknown): Retry['category'] {
  if (error instanceof AgentError) return 'workflow'
  if (error instanceof RangeError) return 'calendar'
  if (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code.startsWith('ERR_SQLITE')
  )
    return 'storage'
  return 'check'
}

function nextSequence(item: Schedule, at: number) {
  const index = item.history.findIndex((entry) => entry.at === at)
  return index < 0 ? 0 : checkSequence(item.history, index) + 1
}

function checked(item: Schedule, run: Run): Schedule {
  // Pin the order of older receipts before truncating history. Two checks
  // in the same millisecond must never acquire one another's Intake link.
  const history = item.history.map((check, index) => ({
    ...check,
    sequence: checkSequence(item.history, index),
  }))
  const sequence = run.sequence ?? nextSequence(item, run.at)
  return { ...item, history: [{ ...run, sequence }, ...history].slice(0, 12) }
}

// This domain owns the timer, event cursor and receipts. Only an explicitly
// pinned private plan can start a run. All other checks stop at Inbox.
export class Schedules {
  private readonly store: Store
  private readonly hidden: HiddenTriggers
  private readonly workflows: Pick<Workflows, 'schedulable' | 'scheduledDraft'>
  private readonly privateRuns: PrivateRuns
  private readonly unavailable = new EventBus<void>()
  private readonly unsaved = new Map<string, { version: string; retry: Retry }>()
  private timer: NodeJS.Timeout | undefined
  private rescanAt = Infinity
  private readonly detach: () => void
  private closed = false
  private queued = false

  constructor(
    store: Store,
    workflows: Pick<Workflows, 'schedulable' | 'scheduledDraft'>,
    privateRuns: PrivateRuns,
    hidden: HiddenTriggers,
  ) {
    this.store = store
    this.hidden = hidden
    this.workflows = workflows
    this.privateRuns = privateRuns
    this.detach = store.subscribe(({ type }) => {
      if (
        ![
          'task.reported',
          'task.failed',
          'discussion.completed',
          'workflow.saved',
          'workflow.deleted',
          'bot.deleted',
          'bot.updated',
          'project.updated',
        ].includes(type)
      )
        return
      this.queue()
    })
    this.tick()
  }

  private queue() {
    if (this.queued || this.closed) return
    // Let observers see all committed facts before processing the trigger.
    this.queued = true
    queueMicrotask(() => {
      this.queued = false
      this.tick()
    })
  }

  // Transport binding can make saved events eligible without a new write.
  scopeChanged() {
    this.queue()
  }

  close() {
    this.closed = true
    this.detach()
    this.unavailable.clear()
    clearTimeout(this.timer)
  }

  onUnavailable(listener: () => void) {
    return this.unavailable.subscribe(listener)
  }

  // If the journal itself is unavailable, keep the backoff effective and
  // visible until the next attempt. Never apply it to a changed rule.
  snapshot() {
    return this.store.list('schedule').map((item) => {
      const pending = this.unsaved.get(item.id)
      return pending?.version === item.version ? { ...item, retry: pending.retry } : item
    })
  }

  // Apply visibility before limiting results. A hidden report cannot
  // displace eligible work, change a catch-up count or advance the cursor.
  private latest(
    item: Schedule,
    hidden: HiddenSources,
    until = Number.MAX_SAFE_INTEGER,
  ): TriggerEvent | undefined {
    const { trigger } = item
    if (trigger.kind !== 'event') return
    const kind = trigger.event === 'discussion.completed' ? 'discussion' : 'task'
    const excluded = (hidden[kind] ??= JSON.stringify([...this.hidden(kind)]))
    const rows = this.store.db
      .prepare(`
      SELECT e.revision, e.created FROM events e
      JOIN entities x ON x.kind=? AND x.id=e.entity
      WHERE e.revision>? AND e.revision<=? AND e.type=? AND x.data ->> 'project' IS ?
        AND e.entity NOT IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM events removed WHERE removed.revision > e.revision
          AND removed.entity = e.entity AND removed.type = x.kind || '.deleted')
        AND x.data ->> 'workflowId' IS NULL AND x.data ->> 'fromSlack' IS NULL
      ORDER BY e.revision DESC LIMIT 2
    `)
      .all(kind, item.through, until, trigger.event, item.project ?? null, excluded)
    const [row] = rows
    if (row)
      return { revision: Number(row.revision), created: Number(row.created), many: rows.length > 1 }
  }

  private wake(at: number) {
    clearTimeout(this.timer)
    if (!this.closed && Number.isFinite(at))
      this.timer = setTimeout(
        () => this.tick(),
        Math.min(3600000, Math.max(1, at - Date.now())),
      ).unref()
  }

  // A failed inventory read leaves even event-only rules needing a wakeup.
  // A subsequent save must not cancel that scan.
  private recover() {
    this.rescanAt = Date.now() + 60_000
    this.wake(this.rescanAt)
    this.unavailable.publish()
  }

  private arm() {
    try {
      let next = this.rescanAt
      for (const item of this.snapshot()) {
        if (item.enabled) next = Math.min(next, item.retry?.retryAt ?? item.nextAt ?? Infinity)
      }
      this.wake(next)
    } catch {
      this.recover()
    }
  }

  private tick() {
    if (this.closed) return
    let items: Schedule[]
    try {
      items = this.snapshot()
      this.rescanAt = Infinity
    } catch {
      this.recover()
      return
    }
    // Account bindings can change without a journal write. Rebuild the
    // exclusions on every scan, including timer retries and startup.
    const hidden: HiddenSources = {}
    for (const pending of items) {
      const at = Date.now()
      const { retry, ...item } = pending
      if (!item.enabled || (retry && retry.retryAt > at)) continue
      let event: TriggerEvent | undefined
      try {
        const job = this.workflows.schedulable(item.workflowId, item.workflowVersion)
        if (!job || (item.privateRunKey && !this.privateRuns.matches(job, item.privateRunKey))) {
          this.record(
            null,
            { ...item, enabled: false, blocked: true, version: randomUUID(), nextAt: undefined },
            {
              at,
              reason: item.trigger.kind === 'time' ? 'clock' : 'event',
              outcome: 'unavailable',
            },
          )
        } else if (item.nextAt !== undefined && item.nextAt <= at) {
          const missed = nextScheduleAt(item.trigger, item.nextAt)! <= at
          this.prepare(
            null,
            { ...item, nextAt: nextScheduleAt(item.trigger, at) },
            missed ? 'catchup' : 'clock',
            item.nextAt,
          )
        } else {
          // Revalidate a failed event against deletion and project scope.
          // Later arrivals cannot replace it while it is backing off.
          event = this.latest(item, hidden, retry?.sourceRevision)
          if (retry?.sourceRevision && event?.revision !== retry.sourceRevision)
            event = this.latest(item, hidden)
          if (event) {
            this.prepare(
              null,
              { ...item, through: event.revision },
              event.many ? 'catchup' : 'event',
            )
            if (retry?.sourceRevision) this.queue()
          } else if (retry) {
            // No eligible source remains, or only a preflight read failed.
            this.store.commit(null, { type: 'schedule.saved', schedule: item })
          }
        }
        this.unsaved.delete(item.id)
      } catch (error) {
        this.defer(pending, error, event)
      }
    }
    this.arm()
  }

  private defer(item: Schedule, error: unknown, event: TriggerEvent | undefined) {
    const failedAt = Date.now()
    const attempts = (item.retry?.attempts ?? 0) + 1
    const retry: Retry = {
      category: category(error),
      attempts,
      failedAt,
      retryAt: failedAt + 15_000 * 2 ** Math.min(2, attempts - 1),
      since: event?.created ?? Math.min(item.nextAt ?? Infinity, item.retry?.since ?? failedAt),
      sourceRevision: event?.revision ?? item.retry?.sourceRevision,
    }
    try {
      // Only retry metadata changes. A check, cursor and any draft or run
      // still advance in one transaction when the occurrence succeeds.
      this.store.commit(null, { type: 'schedule.retrying', schedule: { ...item, retry } })
      this.unsaved.delete(item.id)
    } catch {
      this.unsaved.set(item.id, { version: item.version, retry })
      this.unavailable.publish()
    }
  }

  private record(key: string | null, item: Schedule, run: Run, ...facts: DomainEvent[]) {
    const schedule = checked(item, run)
    this.store.commit(key, { type: 'schedule.checked', schedule }, ...facts)
  }

  private prepare(key: string | null, item: Schedule, reason: Run['reason'], dueAt?: number) {
    const job = this.workflows.schedulable(item.workflowId, item.workflowVersion)
    if (!job) throw new AgentError('Review the updated workflow and team before continuing.', 409)
    const at = Date.now()
    const trigger = {
      at,
      reason,
      dueAt,
      sequence: nextSequence(item, at),
      sourceRevision:
        item.trigger.kind === 'event' && reason !== 'manual' ? item.through : undefined,
    }
    const { existing, question } = this.workflows.scheduledDraft(job, {
      id: item.id,
      version: item.version,
      ...trigger,
    })
    if (existing) {
      this.record(key, item, {
        ...trigger,
        outcome: 'pending',
        questionId: existing.id,
      })
      return 'A brief is already waiting in Inbox.'
    }
    const receipt: Run = {
      ...trigger,
      outcome: 'prepared',
      questionId: question.id,
    }
    if (item.privateRunKey && reason !== 'manual') {
      const result = this.privateRuns.start(
        checked(item, { ...receipt, outcome: 'started' }),
        question,
      )
      if (result === 'started') return 'Private research started.'
      if (result === 'running') {
        this.record(key, item, { ...trigger, outcome: 'running' })
        return 'Private research is already running.'
      }
      receipt.deferred = result
    }
    this.record(key, item, receipt, { type: 'question.requested', question })
    return 'Brief prepared for review.'
  }

  dispatch(key: string, cmd: ScheduleCommand) {
    const current = cmd.type === 'schedule.create' ? undefined : this.store.read('schedule', cmd.id)
    if (cmd.type !== 'schedule.create' && current?.version !== cmd.expected)
      throw new AgentError('This schedule changed. Review it again.', 409)
    if (cmd.type === 'schedule.delete') {
      this.store.commit(key, { type: 'schedule.deleted', id: cmd.id })
      this.unsaved.delete(cmd.id)
      this.arm()
      return 'Schedule removed.'
    }
    if (cmd.type === 'schedule.prepare') {
      if (!current?.enabled) throw new AgentError('Resume this schedule first.', 409)
      return this.prepare(key, current, 'manual')
    }
    if (cmd.type === 'schedule.set' && !cmd.enabled) {
      this.store.commit(key, {
        type: 'schedule.saved',
        schedule: {
          ...current!,
          enabled: false,
          version: randomUUID(),
          nextAt: undefined,
          retry: undefined,
        },
      })
      this.unsaved.delete(cmd.id)
      this.arm()
      return 'Schedule paused.'
    }
    const {
      workflowId,
      workflowVersion,
      trigger: requested,
    } = cmd.type === 'schedule.set' ? current! : cmd
    // Ignore a hidden weekday carried over from a previous weekly choice.
    const trigger =
      requested.kind === 'time' && requested.cadence !== 'weekly'
        ? { ...requested, weekday: 1 }
        : requested
    // Resume reuses a saved trigger which may predate this host's zone data.
    if (trigger.kind === 'time' && !scheduleZone.safeParse(trigger.timeZone).success)
      throw new AgentError(
        'This time zone is unavailable here. Edit the schedule to choose another.',
        409,
      )
    const job = this.workflows.schedulable(workflowId, workflowVersion)
    if (!job) throw new AgentError('Select a current workflow and review its team.', 409)
    const privateRunKey =
      cmd.type === 'schedule.set'
        ? current!.privateRunKey
        : cmd.privateRun
          ? this.privateRuns.approve(job, cmd.privateRun)
          : undefined
    if (privateRunKey && !this.privateRuns.matches(job, privateRunKey))
      throw new AgentError('The private run changed. Edit the schedule to review its team.', 409)
    const schedules = this.store.list('schedule')
    if (!current && schedules.length >= 32)
      throw new AgentError('Remove an old schedule before adding another. You can keep up to 32.')
    if (
      schedules.some(
        (s) =>
          s.id !== current?.id && s.workflowId === job.id && isDeepStrictEqual(s.trigger, trigger),
      )
    )
      throw new AgentError('This workflow already has that schedule.', 409)
    const enabled = cmd.type !== 'schedule.edit' || current!.enabled
    const schedule: Schedule = {
      id: current?.id ?? randomUUID(),
      version: randomUUID(),
      workflowId,
      workflowVersion,
      title: job.title,
      project: job.project,
      enabled,
      blocked: false,
      ...(privateRunKey ? { privateRunKey } : {}),
      trigger,
      through: this.store.revision,
      nextAt: enabled ? nextScheduleAt(trigger, Date.now()) : undefined,
      history: current?.workflowId === job.id ? current.history : [],
    }
    this.store.commit(key, { type: 'schedule.saved', schedule })
    this.unsaved.delete(schedule.id)
    this.arm()
    return enabled ? 'Schedule enabled.' : 'Schedule updated and still paused.'
  }
}
