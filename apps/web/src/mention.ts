import type { SlackRequest, SlackResearch, SlackRule } from '@piteser/core'

export const senderKind = { human: 'Human', bot: 'Agent', owner: 'You' }
export const senderName = (item: SlackRequest | SlackRule) => item.senderLabel || item.senderId
export const channelName = (item: SlackRequest | SlackRule) =>
  '#' + (item.channelLabel || item.channelId)
export const mentionText = (item: SlackRequest) => item.text || 'Mention without text'

export function researchTitle(report: SlackResearch) {
  if (report.status === 'running') return 'Searching projects…'
  if (report.status === 'failed') return 'Research failed'
  switch (report.decision) {
    case 'implement':
      return 'Ready to implement'
    case 'review':
      return 'Review first'
    case 'clarify':
      return 'Ask for details'
    default:
      return 'Research complete'
  }
}

export function mentionStatus(item: SlackRequest) {
  switch (item.status) {
    case 'pending':
      return 'Needs review'
    case 'sending':
      return 'Sending…'
    case 'sent':
      return (item.automatic ? 'Auto-replied' : 'Sent') + (item.resolved ? ' · Done' : '')
    case 'dismissed':
      return 'Dismissed'
    case 'failed':
      return 'Send failed'
    case 'unknown':
      return 'Check Slack'
  }
}
