import { z } from 'zod'
import { slackCommand } from './mentions.ts'
import { discussionCommand } from './board.ts'
import { agentCommand, id } from './contracts.ts'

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
export * from './attachments.ts'
export * from './file-info.ts'
export * from './board.ts'
export * from './mentions.ts'
export * from './slack-verification.ts'
export { SetupError } from './errors.ts'
export { EventBus } from './events.ts'
export { writingStats } from './writing.ts'

export const command = z.discriminatedUnion('type', [
  ...agentCommand.options,
  ...discussionCommand.options,
  ...slackCommand.options,
])
export const request = z.object({ requestId: id, command })
export type Command = z.infer<typeof command>
export * from './specialists.ts'
