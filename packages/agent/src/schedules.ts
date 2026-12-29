import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { nextScheduleAt, type Schedule, type ScheduleCommand } from '@piteser/core'
import { AgentError, type DomainEvent, type Store } from './store.ts'
import type { Workflows } from './workflows.ts'

type Run = Schedule['history'][number]

// The only effect of a trigger is a private Inbox draft. No agent, channel,
// query or approval command is reachable through the schedule interface.
export class Schedules {
  private readonly store: Store
  private readonly workflows: Pick<Workflows, 'schedulable' | 'scheduledDraft'>
  private timer: NodeJS.Timeout | undefined
  private readonly detach: () => void
  private closed = false
  private queued = false

  constructor(store: Store, workflows: Pick<Workflows, 'schedulable' | 'scheduledDraft'>) {
    this.store = store
    this.workflows = workflows
    this.detach = store.subscribe(({ type }) => {
      if (
        this.queued ||
        ![
          'task.reported',
          'task.failed',
          'discussion.completed',
          'workflow.saved',
          'workflow.deleted',
          'bot.deleted',
          'project.updated',
        ].includes(type)
      )
        return
      // Let observers see all committed facts before processing the trigger.
      this.queued = true
      queueMicrotask(() => {
        this.queued = false
        this.tick()
      })
    })
    this.tick()
  }

  close() {
    this.closed = true
    this.detach()
    clearTimeout(this.timer)
  }

  // Replay only events since this rule was enabled. Restrict to matching
  // private work and exclude posts from workflows and incoming messages.
  // No thread text, reports or other event content enters the draft.
  private latest(item: Schedule) {
    const { trigger } = item
    if (trigger.kind !== 'event') return
    const kind = trigger.event === 'discussion.completed' ? 'discussion' : 'task'
    const rows = this.store.db
      .prepare(`
      SELECT e.revision FROM events e
      JOIN entities x ON x.kind=? AND x.id=e.entity
      WHERE e.revision>? AND e.type=? AND x.data ->> 'project' IS ?
        AND x.data ->> 'workflowId' IS NULL AND x.data ->> 'fromSlack' IS NULL
      ORDER BY e.revision DESC LIMIT 2
    `)
      .all(kind, item.through, trigger.event, item.project ?? null)
    return rows.length ? { revision: Number(rows[0]!.revision), many: rows.length > 1 } : undefined
  }

  private arm() {
    clearTimeout(this.timer)
    const upcoming = this.store
      .list('schedule')
      .flatMap((s) => (s.enabled && s.nextAt ? [s.nextAt] : []))
    if (!this.closed && upcoming.length)
      this.timer = setTimeout(
        () => this.tick(),
        Math.min(3600000, Math.max(1, Math.min(...upcoming) - Date.now())),
      ).unref()
  }

  private tick() {
    if (this.closed) return
    try {
      for (const item of this.store.list('schedule')) {
        if (!item.enabled) continue
        const at = Date.now()
        if (!this.workflows.schedulable(item.workflowId, item.workflowVersion)) {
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
        } else if (item.trigger.kind === 'event') {
          const latest = this.latest(item)
          if (latest)
            this.prepare(
              null,
              { ...item, through: latest.revision },
              latest.many ? 'catchup' : 'event',
            )
        }
      }
      this.arm()
    } catch {
      // No progress is persisted for a failed transaction. Retry from the
      // durable fire time or journal position rather than losing the wakeup.
      clearTimeout(this.timer)
      this.timer = setTimeout(() => this.tick(), 60000).unref()
    }
  }

  private record(key: string | null, item: Schedule, run: Run, ...facts: DomainEvent[]) {
    const schedule = { ...item, history: [run, ...item.history].slice(0, 12) }
    this.store.commit(key, { type: 'schedule.checked', schedule }, ...facts)
  }

  private prepare(key: string | null, item: Schedule, reason: Run['reason'], dueAt?: number) {
    const job = this.workflows.schedulable(item.workflowId, item.workflowVersion)
    if (!job) throw new AgentError('Review the updated workflow and team before continuing.', 409)
    const { existing, question } = this.workflows.scheduledDraft(job, item.id)
    const at = Date.now()
    if (existing) {
      this.record(key, item, { at, reason, dueAt, outcome: 'pending', questionId: existing.id })
      return 'A brief is already waiting in Inbox.'
    }
    this.record(
      key,
      item,
      { at, reason, dueAt, outcome: 'prepared', questionId: question.id },
      { type: 'question.requested', question },
    )
    return 'Brief prepared for review.'
  }

  dispatch(key: string, cmd: ScheduleCommand) {
    const current = cmd.type === 'schedule.create' ? undefined : this.store.read('schedule', cmd.id)
    if (cmd.type !== 'schedule.create' && current?.version !== cmd.expected)
      throw new AgentError('This schedule changed. Review it again.', 409)
    if (cmd.type === 'schedule.delete') {
      this.store.commit(key, { type: 'schedule.deleted', id: cmd.id })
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
        schedule: { ...current!, enabled: false, version: randomUUID(), nextAt: undefined },
      })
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
    const job = this.workflows.schedulable(workflowId, workflowVersion)
    if (!job) throw new AgentError('Select a current workflow and review its team.', 409)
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
      trigger,
      through: this.store.revision,
      nextAt: enabled ? nextScheduleAt(trigger, Date.now()) : undefined,
      history: current?.workflowId === job.id ? current.history : [],
    }
    this.store.commit(key, { type: 'schedule.saved', schedule })
    this.arm()
    return enabled ? 'Schedule enabled.' : 'Schedule updated and still paused.'
  }
}
