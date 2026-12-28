import {
  slackDisplayText,
  slackUserTag,
  type SlackRequest,
  type SlackResearch,
  type SlackRule,
} from '@piteser/core'

export const senderKind = { human: 'Human', bot: 'Agent', owner: 'You' }
export const senderName = (item: SlackRequest | SlackRule) => item.senderLabel || item.senderId
export const channelName = (item: SlackRequest | SlackRule) =>
  '#' + (item.channelLabel || item.channelId)
export const mentionText = (item: SlackRequest) =>
  slackDisplayText(item.text, item.userLabels) || 'Mention without text'

// Don't let a group of recipients crowd the message out of a one-line preview.
// A single mention can be the subject of a sentence, so leave it in place.
export function mentionParts(text: string) {
  const recipients: string[] = []
  let end = 0
  for (const tag of text.matchAll(slackUserTag)) {
    if (text.slice(end, tag.index).trim()) break
    recipients.push(tag[0])
    end = tag.index + tag[0].length
  }
  const body = text.slice(end).trimStart()
  return recipients.length > 1 && body ? { recipients, body } : { recipients: [], body: text }
}

export const mentionSubject = (item: SlackRequest) =>
  slackDisplayText(mentionParts(item.text).body, item.userLabels) || 'Mention without text'

export const boardStatus = (item: SlackRequest) =>
  item.delegated ? 'On Board' : item.boardQueued ? 'Queued for Board' : undefined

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
