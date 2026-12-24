import { onMessage } from '@piteser/core'
import {
  createSlackConnector,
  type ConnectorOptions,
  type MessageHandler,
  type SlackSettings,
} from '@piteser/slack'
import { replyText, type Channel, type ChannelHandler } from './handler.ts'

export function slackMessages(handle: ChannelHandler, signal?: AbortSignal): MessageHandler {
  return async (message) => {
    if (signal?.aborted) return null
    // The existing Slack router has checked the app, workspace and sender.
    // Even the owner may only run static checks in a shared channel.
    if (message.kind !== 'dm' || message.text.toLowerCase() === 'ping') return onMessage(message)
    const reply = await handle(
      {
        source: 'slack',
        account: [message.teamId, message.appId, message.userId],
        conversation: [message.channelId, message.threadTs],
        deliveryId: message.id,
        text: message.text,
      },
      signal,
    )
    return reply && !signal?.aborted ? replyText(reply) : null
  }
}

export async function createSlackChannel(
  settings: SlackSettings,
  handle: ChannelHandler,
  options?: ConnectorOptions,
): Promise<Channel> {
  const controller = new AbortController()
  const slack = await createSlackConnector(
    settings,
    slackMessages(handle, controller.signal),
    options,
  )
  return {
    start: slack.start,
    async stop() {
      controller.abort()
      await slack.stop()
    },
  }
}
