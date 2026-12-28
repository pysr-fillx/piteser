import {
  slackDisplayText,
  slackUserTag,
  type DiscussionSummary,
  type SlackIntent,
  type SlackRequest,
  type SlackResearch,
  type SlackRule,
} from '@piteser/core'

export const senderKind = { human: 'Human', bot: 'Agent', owner: 'You' }
export const intentLabel: Record<SlackIntent, string> = {
  connection: 'Connection check',
  capabilities: 'Capabilities',
  readiness: 'Readiness check',
  investigate: 'Investigation',
  implement: 'Implementation request',
  review: 'Owner review',
  ignore: 'No action requested',
}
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

// Old manual handoffs copied raw tags and sometimes cut through a tag at the
// title or preview limit. Rebuild only matching excerpts from the full message.
export function displayBrief<
  T extends Pick<DiscussionSummary, 'id' | 'title' | 'preview' | 'fromSlack'> & { body?: string },
>(post: T, requests?: SlackRequest[]) {
  if (post.fromSlack || !post.id.startsWith('brief-')) return post
  const request = requests?.find((item) => 'brief-' + item.id === post.id)
  if (!request || !request.text.includes('<@')) return post
  const excerpt = (text: string, limit: number) =>
    text.trim().replace(/\s+/g, ' ').slice(0, limit).toWellFormed()
  const display = (text: string) => slackDisplayText(text, request.userLabels)
  return {
    ...post,
    title:
      post.title === excerpt(request.text, 80).trimEnd()
        ? excerpt(mentionSubject(request).split('\n')[0]!, 80)
        : display(post.title),
    preview:
      post.preview === excerpt(request.text, 180)
        ? excerpt(mentionText(request), 180)
        : display(post.preview),
    ...(post.body ? { body: display(post.body) } : {}),
  }
}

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
      return item.deciding ? (item.intent ? 'Checking…' : 'Classifying…') : 'Needs review'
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
