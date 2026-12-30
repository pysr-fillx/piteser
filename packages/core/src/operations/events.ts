import { z } from 'zod'

export const activityStage = z.enum(['intake', 'routing', 'execution', 'delivery'])
export type ActivityStage = z.infer<typeof activityStage>

// An allowlist of observable facts. Labels describe what the event itself proves.
// In particular, a report, model response or owner assessment is not a delivery receipt.
export const activityEvents = {
  'announcement.posted': ['delivery', 'X post confirmed'],
  'announcement.rejected': ['delivery', 'X post rejected'],
  'announcement.unknown': ['delivery', 'X delivery unconfirmed'],
  'announcement.skipped': ['routing', 'No suitable public announcement'],
  'announcement.duplicate': ['routing', 'Duplicate announcement skipped'],
  'slack.mention_received': ['intake', 'Slack request received'],
  'slack.review_requested': ['routing', 'Review requested'],
  'slack.decision_requested': ['routing', 'Classification requested'],
  'slack.classification_started': ['routing', 'Slack classification'],
  'slack.decided': ['routing', 'Routing decision recorded'],
  'slack.delegation_requested': ['routing', 'Private research queued'],
  'slack.delegated': ['routing', 'Handed off to the Board'],
  'slack.delegation_skipped': ['routing', 'Handoff skipped'],
  'slack.research_requested': ['execution', 'Research requested'],
  'slack.research_completed': ['execution', 'Research completed'],
  'slack.research_failed': ['execution', 'Research failed'],
  'slack.resolved': ['routing', 'Research reviewed'],
  'slack.reply_claimed': ['delivery', 'Slack reply claimed'],
  'slack.reply_sent': ['delivery', 'Slack delivery confirmed'],
  'slack.reply_failed': ['delivery', 'Slack delivery failed'],
  'slack.delivery_unknown': ['delivery', 'Slack delivery unconfirmed'],
  'slack.delivery_assessed': ['delivery', 'Owner checked delivery'],
  'delivery.sending': ['delivery', 'Direct reply attempted'],
  'delivery.sent': ['delivery', 'Direct reply confirmed'],
  'delivery.failed': ['delivery', 'Direct reply failed'],
  'delivery.unknown': ['delivery', 'Direct reply unconfirmed'],
  'delivery.assessed': ['delivery', 'Owner checked direct reply'],
  'slack.dismissed': ['routing', 'Request dismissed'],
  'task.created': ['intake', 'Task created'],
  'task.assigned': ['routing', 'Agent assigned'],
  'task.updated': ['routing', 'Task completion updated'],
  'task.dependencies_changed': ['routing', 'Prerequisites updated'],
  'task.work_requested': ['execution', 'Assignment requested'],
  'task.work_started': ['execution', 'Specialist started'],
  'task.stop_requested': ['execution', 'Stop requested'],
  'task.reported': ['execution', 'Specialist report received'],
  'task.failed': ['execution', 'Assignment failed'],
  'task.cancelled': ['execution', 'Assignment cancelled'],
  'run.started': ['execution', 'Conversation run'],
  'discussion.created': ['intake', 'Discussion opened'],
  'discussion.commented': ['intake', 'Comment received'],
  'discussion.started': ['execution', 'Board run'],
  'discussion.turn_claimed': ['execution', 'Board turn claimed'],
  'discussion.reply_posted': ['execution', 'Board reply posted'],
  'discussion.completed': ['execution', 'Board run completed'],
  'discussion.stop_requested': ['execution', 'Board stop requested'],
  'discussion.cancelled': ['execution', 'Board run cancelled'],
  'discussion.failed': ['execution', 'Board run failed'],
  'discussion.patch_noted': ['execution', 'Patch review recorded'],
  'discussion.patch_note_removed': ['execution', 'Patch review removed'],
  'approval.requested': ['routing', 'Action proposed'],
  'approval.accepted': ['routing', 'Action accepted'],
  'approval.denied': ['routing', 'Action declined'],
  'action.completed': ['delivery', 'Action completed'],
  'action.failed': ['delivery', 'Action failed'],
  'question.requested': ['intake', 'Brief prepared'],
  'question.answered': ['routing', 'Brief updated'],
  'question.started': ['routing', 'Workflow started'],
} as const satisfies Record<string, readonly [ActivityStage, string]>

export type ActivityType = keyof typeof activityEvents

export const activityType = z.enum(Object.keys(activityEvents) as ActivityType[])
export const activityPageSize = 30
export const recentEvents = z
  .array(z.strictObject({ at: z.int().nonnegative(), type: activityType }))
  .max(activityPageSize)
