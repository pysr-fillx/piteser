import {
  boardReviewDue,
  informationalFollowup,
  needsSlackCheck,
  type Approval,
  type DiscussionRun,
  type DiscussionSummary,
  type FollowUp,
  type InboxRecord,
  type SlackRequest,
  type Task,
  type Turn,
} from '@piteser/core'
import type { WorkItem, WorkStatus } from '@piteser/core/operations/work'

function state(status: WorkStatus, detail: string) {
  return { status, detail }
}

// A successful specialist run does not close the owner's task.
export function taskState(task: Task, prerequisites: WorkItem['prerequisites']) {
  if (task.done) return state('completed', 'Task marked complete')
  const remaining = prerequisites.filter((edge) => !edge.done).length
  if (remaining)
    return state(
      'blocked',
      remaining + (remaining === 1 ? ' open prerequisite' : ' open prerequisites'),
    )
  switch (task.work?.status) {
    case 'running':
      return state('active', 'Working on the assignment')
    case 'stopping':
      return state('active', 'Stopping the assignment')
    case 'completed':
      return state('review', 'Report ready · Task still open')
    case 'failed':
      return state('failed', 'Assignment failed · Task still open')
    case 'cancelled':
      return state('ready', 'Last run cancelled · Task still open')
    default:
      return state('ready', task.botId ? 'Assigned, awaiting work' : 'Unassigned')
  }
}

export function discussionState(run: DiscussionRun | undefined) {
  if (!run) return state('ready', 'Discussion open')
  if (run.status === 'running')
    return state('active', run.completed + ' of ' + run.total + ' responses recorded')
  if (run.status === 'stopping') return state('active', 'Stopping the discussion')
  return state(run.status, 'Discussion run ' + run.status)
}

export function chatState(
  last: Turn['status'] | null,
  action: Approval | undefined,
  followUp: FollowUp | undefined,
  question: boolean,
  draft: boolean,
) {
  if (last === 'running') return state('active', 'Generating a reply')
  if (action?.status === 'running') return state('active', 'Executing the approved action')
  if (action?.status === 'pending') return state('review', 'Action awaiting your decision')
  if (action?.status === 'failed') return state('failed', 'Action failed')
  if (question) return state('review', 'Waiting for workflow input')
  if (draft) return state('review', 'Team brief proposed')
  if (followUp?.held) return state('blocked', 'Follow-up held · ' + followUp.held)
  if (followUp) return state('ready', 'Follow-up queued')
  if (action?.status === 'denied') return state('cancelled', 'Action declined')
  if (last === 'completed')
    return state('completed', action ? 'Action completed' : 'Reply generated')
  return last ? state(last, 'Reply ' + last) : state('ready', 'Conversation open')
}

export function slackState(
  request: SlackRequest,
  board: DiscussionSummary | undefined,
  record: InboxRecord | undefined,
) {
  if (needsSlackCheck(request)) return state('blocked', 'Delivery unconfirmed · Check before retry')
  if (request.status === 'failed') return state('failed', 'Slack reply failed')
  if (request.status === 'sending') return state('active', 'Sending a Slack reply')
  if (request.deciding) return state('active', 'Routing the request')
  if (request.boardQueued) return state('ready', 'Queued for private research')
  if (board?.running || request.research?.status === 'running')
    return state('active', 'Private research in progress')
  if (request.status === 'dismissed') return state('cancelled', 'Request dismissed')
  if (boardReviewDue(board?.assignment, request, record)) {
    if (board?.assignment?.status === 'failed') return state('failed', 'Private assignment failed')
    return state('review', 'Private assignment awaiting review')
  }
  if (request.research && !request.resolved)
    return request.research.status === 'failed'
      ? state('failed', 'Research failed')
      : state('review', 'Research awaiting review')
  if (request.status === 'sent') return state('completed', 'Slack confirmed the reply')
  if (request.assessment) return state('completed', 'Delivery check closed by owner')
  if (informationalFollowup(request)) return state('completed', 'Filed as a thread update')
  return state('review', 'Slack request awaiting review')
}
