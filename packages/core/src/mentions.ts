import { z } from 'zod'
import { id } from './contracts.ts'

export const slackReplyLimit = 3000
export const slackChecks = {
  ping: 'Pong! Slack is connected.',
  help: 'Mention me with ping to test the connection. Other requests go to the owner for review.',
} as const

const scope = {
  teamId: z.string().regex(/^T[A-Z0-9]{1,63}$/),
  appId: z.string().regex(/^A[A-Z0-9]{1,63}$/),
  channelId: z.string().regex(/^[CG][A-Z0-9]{1,63}$/),
  sender: z.enum(['human', 'bot', 'owner']),
  senderId: z.string().regex(/^[UBW][A-Z0-9]{1,63}$/),
  senderLabel: z.string().min(1).max(100).optional(),
  channelLabel: z.string().min(1).max(100).optional(),
}
const timestamp = z.string().regex(/^\d{1,16}\.\d{1,9}$/)
const message = {
  ...scope,
  threadTs: timestamp,
  messageTs: timestamp,
  text: z.string().max(40000),
}
export const slackMention = z.strictObject({
  ...message,
  eventId: id,
  reviewOnly: z.literal(true).optional(),
})
export type SlackMention = z.infer<typeof slackMention>

export type SlackMentionTransport = {
  ownerId: string
  teamId: string
  appId: string
  send: (
    channelId: string,
    threadTs: string,
    text: string,
  ) => Promise<'sent' | 'failed' | 'unknown'>
}

const reply = z.string().trim().min(1).max(slackReplyLimit)
const version = z.int().positive()
export const slackRequest = z.strictObject({
  ...message,
  id,
  version,
  createdAt: z.number(),
  updatedAt: z.number(),
  status: z.enum(['pending', 'sending', 'sent', 'dismissed', 'unknown', 'failed']),
  reason: z.string(),
  reply: reply.optional(),
  automatic: z.boolean(),
  check: z.enum(['ping', 'help']).optional(),
})
export type SlackRequest = z.infer<typeof slackRequest>
export const slackRule = z.strictObject({ ...scope, id, createdAt: z.number() })
export type SlackRule = z.infer<typeof slackRule>

export function matchesRule(request: SlackMention | SlackRequest, rule: SlackRule) {
  return (
    request.teamId === rule.teamId &&
    request.appId === rule.appId &&
    request.channelId === rule.channelId &&
    request.sender === rule.sender &&
    request.senderId === rule.senderId
  )
}

// An owner can authorize text for a specific revision, never supply a Slack
// destination or impersonate an incoming sender through the web command API.
export const slackCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('slack.reply'), id, version, text: reply }),
  z.strictObject({ type: z.literal('slack.dismiss'), id, version }),
  z.strictObject({ type: z.literal('slack.allow'), id }),
  z.strictObject({ type: z.literal('slack.revoke'), id }),
])
export type SlackCommand = z.infer<typeof slackCommand>
