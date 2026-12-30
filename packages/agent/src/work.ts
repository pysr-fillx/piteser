import { deadlineSignal } from '@piteser/core/deadlines'
import { randomUUID } from 'node:crypto'
import { activeTask, taskGraph } from '@piteser/core'
import type { Approval, Bot, ChatContext, Source, Task, TaskWork } from '@piteser/core'
import type { Models } from './index.ts'
import { AgentError, type DomainEvent, type Store } from './store.ts'
import type { CommandReceipt } from './task-commands.ts'

export const busy = activeTask

export function archive(task: Task): Task {
  if (!task.work) return task
  const history = [task.work, ...(task.workHistory ?? [])].slice(0, 3)
  return { ...task, work: undefined, workHistory: history }
}

export function taskReport(task: Task) {
  const work = task.work ?? task.workHistory?.[0]
  if (!work) return 'No report yet. Assign a specialist and run this task first.'
  const who = 'Piteser · ' + work.bot.name + ' · ' + task.id.slice(0, 8)
  if (work.report) return who + '\n' + work.report
  return who + '\n' + (work.error ?? 'Work is ' + work.status + '.')
}

type Job = {
  source: Source
  id: string
  controller: AbortController
  finish: (reply: string) => void
}

// Each delivery owns its reply channel. The coordinator only returns text to
// that caller and persists a report for later retrieval. Never store addresses.
export class Assignments {
  private readonly store: Store
  private readonly models: Models
  private readonly shutdown: AbortSignal
  private readonly hiddenTasks: () => ReadonlySet<string>
  private readonly active = new Map<string, Job>()
  private readonly pending = new Set<Promise<void>>()
  private readonly detach: () => void

  constructor(
    store: Store,
    models: Models,
    shutdown: AbortSignal,
    hiddenTasks: () => ReadonlySet<string>,
  ) {
    this.store = store
    this.models = models
    this.shutdown = shutdown
    this.hiddenTasks = hiddenTasks
    for (const task of store.list('task')) {
      if (task.work && busy(task))
        this.end(
          task,
          task.work.status === 'stopping'
            ? { status: 'cancelled' }
            : { status: 'failed', error: 'Interrupted by restart. Run this task again.' },
        )
    }
    this.detach = store.subscribe(({ type, id, runId }) => {
      if (type !== 'task.work_requested' || !runId) return
      // Do not invoke the model inside a command or during event publication.
      const work = Promise.resolve().then(() => this.claim(id, runId))
      this.pending.add(work)
      void work.then(
        () => this.pending.delete(work),
        () => {
          this.pending.delete(work)
          this.release(id, runId, 'Could not save the report. Check Tasks before retrying.')
          console.error('Could not persist a specialist report.')
        },
      )
    })
  }

  get running() {
    return this.active.size
  }

  start(
    key: string,
    source: Source,
    task: Task,
    bot: Bot,
    create?: { approval?: Approval; origin?: CommandReceipt | undefined },
  ) {
    const approval = create?.approval
    if (this.active.has(task.id)) throw new AgentError('This task is already running.', 409)
    if (
      task.dependsOn?.length &&
      taskGraph(this.store.list('task'), this.hiddenTasks()).blocked(task)
    )
      throw new AgentError('Complete all dependencies before running this task.', 409)
    const work: TaskWork = {
      id: randomUUID(),
      status: 'running',
      startedAt: Date.now(),
      bot,
      approvalId: approval?.id,
    }
    const assigned: Task = { ...archive(task), botId: bot.id, botName: bot.name }
    const facts: DomainEvent[] = []
    if (approval)
      facts.push({
        type: 'approval.accepted',
        approval: { ...approval, taskId: task.id, status: 'running' },
      })
    if (create) {
      facts.push({
        type: 'task.created',
        fromThread: approval?.threadId,
        task,
        origin: create.origin && { ...create.origin, recipient: { id: bot.id, name: bot.name } },
      })
      facts.push({ type: 'task.assigned', task: assigned })
    }
    facts.push({ type: 'task.work_requested', task: { ...assigned, work } })
    const completion = Promise.withResolvers<string>()
    this.active.set(task.id, {
      source,
      id: work.id,
      controller: new AbortController(),
      finish: completion.resolve,
    })
    try {
      this.store.commit(key, ...facts)
    } catch (error) {
      this.active.delete(task.id)
      throw error
    }
    return source === 'web'
      ? 'Assigned to ' + bot.name + '. Follow progress in Tasks.'
      : completion.promise
  }

  stop(key: string, task: Task) {
    const job = this.active.get(task.id)
    if (!job || task.work?.id !== job.id || task.work.status !== 'running')
      throw new AgentError('This task is not running.', 409)
    this.store.commit(key, {
      type: 'task.stop_requested',
      task: { ...task, work: { ...task.work, status: 'stopping' } },
    })
    job.controller.abort()
    return 'Stopping work on this task.'
  }

  private unavailable(task: Task) {
    const hidden = this.hiddenTasks()
    return hidden.has(task.id) || task.dependsOn?.some((id) => hidden.has(id))
  }

  private async claim(id: string, runId: string) {
    const job = this.active.get(id)
    if (job?.id !== runId) return
    const task = this.store.read('task', id)
    const receipt = 'assignment:' + runId
    if (!task || task.work?.id !== runId || !busy(task) || this.store.has(receipt)) return
    if (this.shutdown.aborted || task.work.status === 'stopping' || this.unavailable(task))
      return this.end(task, { status: 'cancelled' })
    const { bot } = task.work
    const signal = AbortSignal.any([job.controller.signal, this.shutdown, deadlineSignal(120000)])
    const context: ChatContext = {
      bot,
      assignment: { taskId: id },
      ...(job.source === 'web' ? { projectQuery: task.title } : {}),
      threadId: id,
      runId,
      selection: { provider: bot.provider, model: bot.model },
      prompt: task.title,
      history: [],
      tasks: [],
      memories: [],
    }
    this.store.commit(receipt, { type: 'task.work_started', task })
    if (this.unavailable(task)) return this.end(task, { status: 'cancelled' })
    let report = ''
    try {
      signal.throwIfAborted()
      for await (const part of this.models.generate(context, signal)) {
        signal.throwIfAborted()
        report += part
        if (report.length > 8000) throw new Error('Report too long')
      }
      signal.throwIfAborted()
      report = report.trim()
      if (!report) throw new Error('Empty report')
    } catch {
      const latest = this.store.read('task', id)
      if (latest?.work?.id !== runId || !busy(latest)) return
      const cancelled = job.controller.signal.aborted || this.shutdown.aborted
      return this.end(
        latest,
        cancelled
          ? { status: 'cancelled' }
          : {
              status: 'failed',
              error: signal.aborted
                ? 'The specialist timed out.'
                : 'The specialist could not reply. Check the model and try again.',
            },
      )
    }
    // Specialist text is a report, never an action or another delegation.
    if (this.unavailable(task)) return this.end(task, { status: 'cancelled' })
    this.end(task, { status: 'completed', report })
  }

  private end(
    task: Task,
    outcome:
      | { status: 'completed'; report: string }
      | { status: 'failed'; error: string }
      | { status: 'cancelled' },
  ) {
    if (!task.work) return
    const work = { ...task.work, ...outcome, finishedAt: Date.now() }
    const updated = { ...task, work }
    const events: DomainEvent[] = [
      {
        type:
          outcome.status === 'completed'
            ? 'task.reported'
            : outcome.status === 'failed'
              ? 'task.failed'
              : 'task.cancelled',
        task: updated,
      },
    ]
    const approval = work.approvalId && this.store.read('approval', work.approvalId)
    if (approval && approval.status === 'running') {
      events.push(
        outcome.status === 'completed'
          ? {
              type: 'action.completed',
              approval: { ...approval, status: 'completed', finishedAt: work.finishedAt },
            }
          : {
              type: 'action.failed',
              approval: {
                ...approval,
                status: 'failed',
                finishedAt: work.finishedAt,
                error: outcome.status === 'cancelled' ? 'Work stopped.' : outcome.error,
              },
            },
      )
    }
    this.store.commit(null, ...events)
    this.release(task.id, work.id, taskReport(updated))
  }

  private release(id: string, runId: string, reply: string) {
    const job = this.active.get(id)
    if (job?.id !== runId) return
    this.active.delete(id)
    job.finish(this.hiddenTasks().has(id) ? 'Task no longer available.' : reply)
  }

  async close() {
    this.detach()
    await Promise.allSettled(this.pending)
    for (const [id, job] of this.active) {
      const task = this.store.read('task', id)
      if (task?.work?.id === job.id && busy(task)) this.end(task, { status: 'cancelled' })
    }
  }
}
