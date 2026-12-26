import type { SlackRequest, SlackRule } from '@piteser/core'

export const senderKind = { human: 'Human', bot: 'Agent', owner: 'You' }
export const senderName = (item: SlackRequest | SlackRule) => item.senderLabel || item.senderId
export const channelName = (item: SlackRequest | SlackRule) =>
  '#' + (item.channelLabel || item.channelId)
export const mentionText = (item: SlackRequest) => item.text || 'Mention without text'

export function mentionStatus(item: SlackRequest) {
  switch (item.status) {
    case 'pending':
      return 'Needs review'
    case 'sending':
      return 'Sending…'
    case 'sent':
      return item.automatic ? 'Auto-replied' : 'Sent'
    case 'dismissed':
      return 'Dismissed'
    case 'failed':
      return 'Send failed'
    case 'unknown':
      return 'Check Slack'
  }
}
