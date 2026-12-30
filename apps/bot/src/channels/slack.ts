import { onMessage } from '@piteser/core'
import {
  createSlackConnector,
  type ConnectorOptions,
  type MessageHandler,
  type SlackSettings,
} from '@piteser/slack'
import { replyText, type Channel, type ChannelHandler } from './handler.ts'
import type { ChannelFiles } from './files.ts'
import { slackTransfer } from './transfers.ts'

export function slackMessages(
  handle: ChannelHandler,
  signal?: AbortSignal,
  files?: ChannelFiles,
): MessageHandler {
  return async (message, capture) => {
    if (signal?.aborted) return null
    // The existing Slack router has checked the app, workspace and sender.
    // Even the owner may only run static checks in a shared channel.
    if (message.kind !== 'dm') return onMessage(message)
    files?.observe('slack', [message.channelId, message.threadTs], message.id, message.files)
    if (message.files) return null
    if (message.text.toLowerCase() === 'ping') return onMessage(message)
    const reply = await handle(
      {
        source: 'slack',
        account: [message.teamId, message.appId, message.userId],
        conversation: [message.channelId, message.threadTs],
        deliveryId: message.id,
        text: message.text,
        ...(message.allowLearning === false ? { allowLearning: false } : {}),
      },
      signal,
      capture,
    )
    return reply && !signal?.aborted ? replyText(reply) : null
  }
}

export async function createSlackChannel(
  settings: SlackSettings,
  handle: ChannelHandler,
  options?: ConnectorOptions & { files?: ChannelFiles; fileFetch?: typeof fetch },
): Promise<Channel> {
  const controller = new AbortController()
  const slack = await createSlackConnector(
    settings,
    slackMessages(handle, controller.signal, options?.files),
    {
      ...options,
      onFilePermissions(permissions) {
        options?.onFilePermissions?.(permissions)
        options?.files?.bind(
          slackTransfer(
            settings,
            permissions,
            controller.signal,
            options.fileFetch ?? globalThis.fetch,
          ),
        )
      },
    },
  )
  // The connector has authenticated this installation. Restore command
  // access even for a DM-only adapter with no public mention transport.
  handle.bindAccount?.('slack', [settings.teamId, settings.appId, settings.ownerId])
  return {
    start: slack.start,
    async stop() {
      controller.abort()
      await slack.stop()
    },
  }
}
