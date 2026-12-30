import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  projectNames,
  projectMembers,
  projectSpecialists,
  readyForReview,
  slackVerificationTarget,
  specialistProject,
  workflowBrief,
  workflowDefinition,
  type Question,
  type ScheduleOccurrence,
  type SlackVerificationTarget,
  type Workflow,
  type WorkflowCommand,
  type WorkflowDefinition,
} from '@piteser/core'
import type { DiscussionBoard } from './board.ts'
import type { Connectors } from './connectors.ts'
import type { SlackReportRule } from './slack-targets.ts'
import { AgentError, type DomainEvent, type Store } from './store.ts'

type Research = Extract<Workflow, { kind: 'research' }>

// Only offer a choice the host can resolve without guessing the sender.
// The paired app gets labels and the time offset. IDs stay on the server.
function deliveries(rules: SlackReportRule[], store: Store): Workflow[] {
  const jobs: Workflow[] = []
  for (const project of ['cashmine', 'fillx'] as const) {
    const approved = rules.filter((rule) => rule.project === project)
    const unique = approved.filter(
      (r) => approved.filter((s) => s.title === r.title && s.channel === r.channel).length === 1,
    )
    if (!unique.length) continue
    const specialistIds = projectSpecialists
      .filter((bot) => bot.project === project && store.read('bot', bot.id))
      .map((bot) => bot.id)
    if (!specialistIds.length) continue
    jobs.push({
      id: 'delivery-' + project,
      version: createHash('sha256')
        .update(JSON.stringify([unique, specialistIds]))
        .digest('hex'),
      kind: 'delivery',
      project,
      title: projectNames[project] + ' weekly delivery check',
      brief: 'Check whether the approved report arrived in Slack on the requested local date.',
      finish: 'Give the delivery result and any limits. A post alone cannot prove a scheduled run.',
      inputs: ['Report', 'Slack channel', 'Delivery date'],
      specialistIds,
      reports: unique.map(({ title, channel, offsetMinutes, period }) => ({
        title,
        channel,
        offsetMinutes,
        ...(period ? { period } : {}),
      })),
    })
  }
  return jobs
}

function deliveryTarget(job: Workflow, answers: string[], rules: SlackReportRule[]) {
  if (answers.length !== job.inputs.length) throw new AgentError('Check the workflow inputs.', 422)
  if (job.kind !== 'delivery') return
  const [report, channel, date] = answers
  const candidates = rules.filter(
    (item) =>
      item.project === job.project &&
      (!report || item.title === report) &&
      (!channel || '#' + item.channel === channel),
  )
  if (
    !candidates.length ||
    (report && channel && candidates.length !== 1) ||
    (date && !slackVerificationTarget.shape.date.safeParse(date).success)
  ) {
    throw new AgentError('Choose an approved report, channel and a valid date.', 422)
  }
  if (!report || !channel || !date) return
  const { project: _project, ...target } = candidates[0]!
  return slackVerificationTarget.parse({ ...target, date })
}

function pending(job: Workflow, answers: string[], threadId?: string): Question {
  const createdAt = Date.now()
  return {
    id: randomUUID(),
    version: randomUUID(),
    workflow: job,
    ...(threadId ? { threadId } : {}),
    answers,
    createdAt,
    expiresAt: createdAt + 7 * 86400000,
  }
}

function eligibleTeam(store: Store, { project, specialistIds }: WorkflowDefinition) {
  const bots = store.list('bot')
  const team = project ? projectMembers(project, bots, store.list('project')) : bots
  return specialistIds.every((id) => team.some((b) => b.id === id && !b.coordinator))
}

export class Workflows {
  private readonly store: Store
  private readonly services: Connectors
  private readonly board: DiscussionBoard
  private readonly reports: SlackReportRule[]
  private readonly detach: () => void
  private expiry: NodeJS.Timeout | undefined

  constructor(store: Store, services: Connectors, board: DiscussionBoard) {
    this.store = store
    this.services = services
    this.board = board
    this.reports = services.slackVerification?.select.reports?.() ?? []
    this.detach = store.subscribe(({ type }) => {
      if (type === 'question.requested') this.scheduleExpiry()
    })
    this.scheduleExpiry()
  }

  private scheduleExpiry() {
    clearTimeout(this.expiry)
    const now = Date.now()
    const workflows = this.list()
    let next = Infinity
    const stale: DomainEvent[] = []
    for (const item of this.store.list('question')) {
      if (
        item.expiresAt <= now ||
        (!item.threadId &&
          !workflows.some(
            (job) => job.id === item.workflow.id && job.version === item.workflow.version,
          ))
      ) {
        stale.push({ type: 'question.expired', id: item.id })
      } else next = Math.min(next, item.expiresAt)
    }
    if (stale.length) this.store.commit(null, ...stale)
    if (Number.isFinite(next))
      this.expiry = setTimeout(() => this.scheduleExpiry(), next - now).unref()
  }

  close() {
    this.detach()
    clearTimeout(this.expiry)
  }

  private list(rules = this.reports) {
    return [...deliveries(rules, this.store), ...this.store.list('workflow')]
  }

  snapshot() {
    const workflows = this.list()
    return {
      workflows,
      questions: this.store
        .list('question')
        .filter(
          (item) =>
            item.expiresAt > Date.now() &&
            (item.threadId ||
              workflows.some(
                (job) => job.id === item.workflow.id && job.version === item.workflow.version,
              )),
        ),
    }
  }

  private withdraw(matches: (item: Question) => boolean): DomainEvent[] {
    return this.store
      .list('question')
      .filter(matches)
      .map(({ id }) => ({ type: 'question.withdrawn', id }))
  }

  forThread(threadId: string) {
    return this.withdraw((item) => item.threadId === threadId)
  }

  // A model can ask for a missing detail on one private brief. It cannot
  // create a reusable template, request a lookup or choose an account.
  clarify(threadId: string, definition: WorkflowDefinition) {
    const parsed = workflowDefinition.safeParse(definition)
    if (!parsed.success || !eligibleTeam(this.store, definition)) return
    const job: Research = {
      ...parsed.data,
      id: randomUUID(),
      version: randomUUID(),
      kind: 'research',
    }
    return pending(job, [''], threadId)
  }

  private team(definition: WorkflowDefinition) {
    if (!eligibleTeam(this.store, definition)) {
      throw new AgentError('Choose available specialists for this project.', 409)
    }
  }

  // Resolve the current version before preparing either kind of schedule.
  schedulable(id: string, version: string) {
    const job = this.list().find((item) => item.id === id && item.version === version)
    return job && eligibleTeam(this.store, job) ? job : undefined
  }

  scheduledDraft(job: Workflow, scheduleOrigin: ScheduleOccurrence) {
    this.scheduleExpiry()
    const existing = this.store.list('question').find((q) => q.workflow.id === job.id)
    if (existing) return { existing }
    return {
      question: {
        ...pending(
          job,
          job.inputs.map(() => ''),
        ),
        scheduleId: scheduleOrigin.id,
        scheduleOrigin,
      },
    }
  }

  dispatch(key: string, cmd: WorkflowCommand, running: number, session: string) {
    switch (cmd.type) {
      case 'workflow.create':
      case 'workflow.edit':
      case 'workflow.delete': {
        const creating = cmd.type === 'workflow.create'
        const id = creating ? randomUUID() : cmd.id
        if (!creating && this.store.read('workflow', id)?.version !== cmd.expected)
          throw new AgentError('This workflow changed. Review it again.', 409)
        const stale = this.withdraw((q) => q.workflow.id === id)
        if (cmd.type === 'workflow.delete') {
          this.store.commit(key, { type: 'workflow.deleted', id }, ...stale)
          return 'Workflow removed.'
        }
        this.team(cmd.definition)
        const workflow: Research = {
          ...cmd.definition,
          id,
          version: randomUUID(),
          kind: 'research',
        }
        this.store.commit(key, { type: 'workflow.saved', workflow }, ...stale)
        return 'Workflow saved.'
      }
      case 'workflow.prepare': {
        const workflow = this.list().find((job) => job.id === cmd.id)
        if (!workflow || workflow.version !== cmd.expected)
          throw new AgentError('This workflow changed. Review it again.', 409)
        this.team(workflow)
        deliveryTarget(workflow, cmd.answers, this.reports)
        this.scheduleExpiry()
        if (this.store.list('question').some((item) => item.workflow.id === workflow.id))
          throw new AgentError('This workflow already has a draft. Continue it in Inbox.', 409)
        this.store.commit(key, {
          type: 'question.requested',
          question: pending(workflow, cmd.answers),
        })
        return 'Brief saved for review.'
      }
    }

    const item = this.store.read('question', cmd.id)
    if (!item || item.version !== cmd.expected || item.expiresAt <= Date.now())
      throw new AgentError('This brief changed or expired. Check Inbox.', 409)
    if (cmd.type === 'question.withdraw') {
      this.store.commit(key, { type: 'question.withdrawn', id: item.id })
      return 'Brief withdrawn.'
    }
    const job = item.workflow
    const rules =
      job.kind === 'delivery' ? (this.services.slackVerification?.select.reports?.() ?? []) : []
    if (
      !item.threadId &&
      !this.list(rules).some((current) => current.id === job.id && current.version === job.version)
    )
      throw new AgentError(
        'The workflow or its approved reports changed. Review the host configuration.',
        409,
      )
    if (cmd.type === 'question.answer') {
      deliveryTarget(job, cmd.answers, rules)
      this.store.commit(key, {
        type: 'question.answered',
        question: { ...item, version: randomUUID(), answers: cmd.answers },
      })
      return 'Answers saved. Review the team before starting.'
    }

    if (!readyForReview(item))
      throw new AgentError('Complete the missing inputs before starting.', 422)
    this.team(job)
    const repos = job.specialistIds.map((id) => this.services.specialists?.scopes[id]?.repos ?? [])
    if (
      !isDeepStrictEqual(
        job.specialistIds,
        cmd.specialists.map((bot) => bot.id),
      ) ||
      !isDeepStrictEqual(repos, cmd.repositories) ||
      !isDeepStrictEqual(workflowBrief(item), cmd.reviewedBrief)
    ) {
      throw new AgentError('Review the latest brief, evidence and team before starting.', 409)
    }
    const target: SlackVerificationTarget | undefined = deliveryTarget(job, item.answers, rules)
    if (
      job.kind === 'delivery' &&
      (!target || job.specialistIds.some((id) => specialistProject(id) !== job.project))
    )
      throw new AgentError('Review the approved Slack check again.', 409)
    return this.board.fromWorkflow(key, cmd, job, target, running, {
      session,
      scheduleId: item.scheduleId,
      scheduleOrigin: item.scheduleOrigin,
    })
  }
}
