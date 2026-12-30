import {
  botLabel,
  projectMembers,
  readyForReview,
  workflowDiscussionId,
  type DiscussionSummary,
  type Question,
  type Workflow,
  type Workspace,
} from '@piteser/core'
import {
  automationPageSize,
  type AutomationDetail,
  type AutomationsQuery,
  type AutomationsResult,
  type WorkflowOutcome,
} from '@piteser/core/operations/automations'
import { scheduleEntry } from '@piteser/core/operations/intake'
import { projectWork, workReferences } from './work.ts'
import { triggeringWork } from './triggers.ts'
import type { Agent } from '../index.ts'

function teamFor(state: Workspace, job: Workflow) {
  const members = job.project ? projectMembers(job.project, state.bots, state.projects) : state.bots
  return job.specialistIds.map((id) => {
    const bot = state.bots.find((member) => member.id === id)
    return {
      id,
      name: bot ? botLabel(bot) : 'Former specialist',
      eligible: members.some((member) => !member.coordinator && member.id === id),
    }
  })
}

function draft(question: Question | undefined) {
  if (question)
    return {
      work: question.threadId
        ? { kind: 'thread' as const, id: question.threadId }
        : { kind: 'question' as const, id: question.id },
      ready: readyForReview(question),
      expiresAt: question.expiresAt,
      scheduleId: question.scheduleId,
    }
}

function work(agent: Agent, post: DiscussionSummary, job?: Workflow): WorkflowOutcome {
  // A completed assignment may report an inconclusive check. lastDelivery
  // retains an older success. Read the actual coordinator receipt for the
  // assignment on this page and never copy provider identities or permalinks.
  const receipt =
    (job?.kind === 'delivery' || post.lastDelivery) && post.assignment
      ? agent.store
          .read('discussion', post.id)
          ?.comments.findLast(
            (entry) => entry.runId === post.assignment?.id && entry.slackVerification,
          )?.slackVerification
      : undefined
  return {
    id: post.id,
    workflowVersion: post.workflowVersion,
    createdAt: post.createdAt,
    assignment: post.assignment?.status,
    delivery: receipt && { date: receipt.date, status: receipt.status },
  }
}

function details(
  agent: Agent,
  state: Workspace,
  { focus, offset = 0 }: AutomationsQuery,
): AutomationDetail | null {
  if (!focus) return null
  if (focus.kind === 'release') {
    const announcements = projectWork(agent).filter(
      (item) => item.kind === 'announcement' && item.project === focus.id,
    )
    if (!announcements.length) return null
    return {
      ...focus,
      total: announcements.length,
      work: announcements
        .slice(offset, offset + automationPageSize)
        .map(({ id, title, updatedAt, detail, status }) => ({
          id,
          title,
          updatedAt,
          detail,
          status,
        })),
    }
  }
  if (focus.kind === 'slack') {
    // The workspace projection has already applied installation and owner
    // checks. No unscoped Slack records, message bodies or grants cross here.
    const all = (state.slackRequests ?? []).toSorted((a, b) => b.createdAt - a.createdAt)
    const rules = (state.slackRules ?? []).map(
      ({ sender, senderId, senderLabel, channelId, channelLabel, createdAt }) => ({
        sender,
        senderId,
        senderLabel,
        channelId,
        channelLabel,
        createdAt,
      }),
    )
    const requests = all.slice(offset, offset + automationPageSize).map((request) => ({
      id: request.id,
      createdAt: request.createdAt,
      channelId: request.channelId,
      channelLabel: request.channelLabel,
      automatic: request.automatic,
      status: request.status,
      observed: request.observed,
      recovered: request.recovered,
      intent: request.intent,
      deciding: request.deciding,
      delegated: !!request.delegated,
      queued: !!request.boardQueued,
      assessment: request.assessment && {
        observation: request.assessment.observation,
        at: request.assessment.at,
      },
      research: request.research?.status,
    }))
    return { kind: 'slack', requests, rules, total: all.length }
  }
  const { id } = focus
  const schedule =
    focus.kind === 'schedule' ? state.schedules?.find((item) => item.id === id) : undefined
  const workflowId = schedule?.workflowId ?? id
  const job = state.workflows?.find((item) => item.id === workflowId)
  const goal =
    job && (!schedule || schedule.workflowVersion === job.version)
      ? {
          finish: job.finish,
          inputs: job.inputs,
          team: teamFor(state, job),
          reports: job.kind === 'delivery' ? job.reports : undefined,
        }
      : undefined
  const posts = state.discussions.filter(
    (post) => post.workflowId === workflowId && !post.fromSlack,
  )
  if (focus.kind === 'workflow') {
    if (!goal) return null
    posts.sort((a, b) => b.createdAt - a.createdAt)
    return {
      kind: 'workflow',
      id,
      goal,
      total: posts.length,
      work: posts.slice(offset, offset + automationPageSize).map((post) => work(agent, post, job)),
    }
  }
  if (!schedule) return null
  const byId = new Map(posts.map((post) => [post.id, post]))
  const visible = schedule.history.some((check) => check.sourceRevision)
    ? workReferences(agent)
    : undefined
  const checks = schedule.history.map(({ questionId, ...entry }, index) => {
    // A "pending" check found a draft created by an earlier trigger or by
    // the owner. Only the originating check owns the resulting work.
    const post =
      questionId && (entry.outcome === 'prepared' || entry.outcome === 'started')
        ? byId.get(workflowDiscussionId(questionId))
        : undefined
    const question = questionId
      ? state.questions?.find((item) => item.id === questionId && item.workflow.id === workflowId)
      : undefined
    return {
      ...entry,
      entry: scheduleEntry(schedule.history, index),
      triggeredBy: visible && triggeringWork(agent.store, visible, entry.sourceRevision),
      work: post && work(agent, post, job),
      pending: draft(question),
    }
  })
  return { kind: 'schedule', id, goal, checks }
}

export function readAutomations(agent: Agent, query: AutomationsQuery): AutomationsResult {
  const state = agent.snapshot()
  const now = Date.now()
  const schedules = (state.schedules ?? []).map(({ history, privateRunKey, ...item }) => {
    const due = item.nextAt ?? item.retry?.since
    return {
      ...item,
      automatic: !!privateRunKey,
      overdueMs: item.enabled && due !== undefined ? Math.max(0, now - due) : 0,
      last: history[0]?.outcome,
    }
  })
  const workflows = (state.workflows ?? []).map((job) => ({
    id: job.id,
    version: job.version,
    title: job.title,
    project: job.project,
    kind: job.kind,
    eligible: teamFor(state, job).every((member) => member.eligible),
    pending: draft(
      state.questions?.find(
        (item) =>
          !item.threadId && item.workflow.id === job.id && item.workflow.version === job.version,
      ),
    ),
  }))
  const monitor = state.slackMonitoring
  const slack = {
    ownerMessages: !!state.slack,
    mentions: !!state.slackReplies,
    delegates: !!state.slackAutoBoard,
    classifies: !!state.slackDecisions,
    research: !!state.slackResearchEnabled,
    replies: !!state.slackWorkspaceReplies,
    agentReplies: !!state.slackAgentReplies,
    fixedRules: state.slackRules?.length ?? 0,
    monitor: monitor && {
      enabled: monitor.enabled,
      channels: monitor.channels,
      checkedAt: monitor.checkedAt,
      error: monitor.error,
    },
  }
  const focus =
    query.focus ??
    (schedules[0]
      ? { kind: 'schedule', id: schedules[0].id }
      : workflows[0]
        ? { kind: 'workflow', id: workflows[0].id }
        : { kind: 'slack' })
  return {
    revision: state.revision,
    releases: [
      ...new Set(agent.store.list('announcement').map((receipt) => receipt.project)),
    ].sort(),
    schedules,
    workflows,
    slack,
    selected: details(agent, state, { ...query, focus }),
  }
}
