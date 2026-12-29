import { z } from 'zod'
import { slackCommand } from './mentions.ts'
import { inboxCommand } from './inbox.ts'
import { discussionCommand } from './board.ts'
import { workflowCommand } from './workflows.ts'
import { scheduleCommand } from './schedules.ts'
import { agentCommand, id } from './contracts.ts'
import { resultSeen } from './continuity.ts'
import { followUpCommand } from './follow-up.ts'

// Only command text is needed here. Adapters own credentials and delivery.
export function onMessage({ text }: { readonly text: string }): string | null {
  switch (text.toLowerCase()) {
    case 'ping':
      return 'Pong! Slack is connected.'
    case 'help':
      return 'Send ping to test the Slack connection.'
    default:
      return null
  }
}

export * from './contracts.ts'
export * from './continuity.ts'
export * from './follow-up.ts'
export * from './attachments.ts'
export * from './file-info.ts'
export * from './board.ts'
export * from './board-evidence.ts'
export * from './patch-notes.ts'
export * from './workflows.ts'
export * from './schedules.ts'
export * from './notifications.ts'
export * from './mentions.ts'
export * from './inbox.ts'
export * from './timeline.ts'
export * from './task-graph.ts'
export * from './slack-verification.ts'
export { SetupError } from './errors.ts'
export { EventBus } from './events.ts'
export { writingStats } from './writing.ts'

export const command = z.discriminatedUnion('type', [
  resultSeen,
  ...followUpCommand.options,
  ...agentCommand.options,
  ...discussionCommand.options,
  ...workflowCommand.options,
  ...scheduleCommand.options,
  ...slackCommand.options,
  ...inboxCommand.options,
])
export const request = z.object({ requestId: id, command })
export type Command = z.infer<typeof command>
export * from './specialists.ts'
export * from './projects.ts'
