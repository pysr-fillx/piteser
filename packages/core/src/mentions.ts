import { z } from 'zod'
import { id } from './contracts.ts'
import { projectKey } from './projects.ts'

export const slackReplyLimit = 3000
export const slackIntent = z.enum([
  'connection',
  'capabilities',
  'readiness',
  'investigate',
  'implement',
  'review',
  'ignore',
])
export type SlackIntent = z.infer<typeof slackIntent>

// Recognize status examples and a bare Markdown filename, never a path or a command.
export function stripSlackStatusMarkup(text: string) {
  return text.replace(
    /`(DONE|NEED: (?:what, from whom|\.\.\.|…)|BLOCKED: (?:why|\.\.\.|…)|[a-zA-Z][\w-]{0,63}\.md)`/gu,
    '$1',
  )
}
// Only simple route patterns, repository coordinates and revisions are safe
// in a technical brief. Commands, code blocks and traversal stay in review.
export function stripSlackInventoryMarkup(text: string) {
  return stripSlackStatusMarkup(text).replace(
    /`(main|[a-fA-F\d]{7,40}|[\w-]+\/[\w-]+(?:\.[\w-]+)*|(?:(?:GET|HEAD|POST|PUT|PATCH|DELETE) )?(?:\/(?:[\w-]+|:[\w-]+))+(?:\/\*)?|(?:backend|frontend|mobile|src|apps|packages)\/(?:[\w-]+\/)*(?:[\w-]+(?:\.[\w-]+)*\.[cm]?[jt]sx?)?)`/gu,
    '$1',
  )
}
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
const observationKind = z.enum(['direct', 'owner', 'name', 'thread'])
const message = {
  ...scope,
  threadTs: timestamp,
  messageTs: timestamp,
  text: z.string().max(40000),
  // Provenance is set by the read-only history adapter, never by a Slack
  // sender. An observed request always requires approval for an external reply.
  observed: observationKind.optional(),
  recovered: z.boolean().optional(),
  followupContext: z.string().max(4000).optional(),
}
export const slackMention = z.strictObject({
  ...message,
  eventId: id,
  // Transient, same-author observations verified by the history adapter.
  // Missing text marks a gap that private context may never cross.
  historyContext: z
    .array(
      z.strictObject({
        messageTs: timestamp,
        observed: observationKind,
        text: z.string().max(4000).optional(),
      }),
    )
    .max(32)
    .optional(),
  // The paired operator can inspect the admitted source independently of the
  // normalized task text. Never persist the transport envelope or credentials.
  originalText: message.text.optional(),
  reviewOnly: z.literal(true).optional(),
  researchOnly: z.literal(true).optional(),
})
export type SlackMention = z.infer<typeof slackMention>

const slackLocation = { channelId: scope.channelId, threadTs: timestamp, messageTs: timestamp }
export type SlackHistory<Signal> = {
  channels: (signal: Signal) => Promise<{ id: string; name: string }[]>
  scan: (
    channelId: string,
    window: { since: number; until: number; threads: readonly string[]; recovered: boolean },
    signal: Signal,
  ) => Promise<SlackMention[]>
  replay: (
    location: Pick<SlackMention, 'channelId' | 'threadTs' | 'messageTs'>,
    signal: Signal,
  ) => Promise<SlackMention | undefined>
}

export type SlackMentionTransport = {
  ownerId: string
  teamId: string
  appId: string
  lookupLabel?: (id: string) => Promise<string | undefined>
  confirmDirect?: (request: SlackRequest) => Promise<boolean>
  send: (
    channelId: string,
    threadTs: string,
    text: string,
  ) => Promise<'sent' | 'failed' | 'unknown'>
}

const reply = z.string().trim().min(1).max(slackReplyLimit)
const version = z.int().positive()
const observation = z.enum(['found', 'not_found'])
export function movingFromChatToSlack(text: string) {
  return (
    /\bfrom\s+google\s+chat\b[^.!?\n]{0,100}\bto\s+slack\b/i.test(text) &&
    /\b(?:move|moving|switch|switching|migrate|migrating|redirect|forward|transfer)\b/i.test(text)
  )
}

export const slackResearch = z.strictObject({
  id,
  runId: id,
  status: z.enum(['running', 'completed', 'failed']),
  startedAt: z.int().nonnegative(),
  finishedAt: z.int().nonnegative().optional(),
  decision: z.enum(['implement', 'review', 'clarify']).optional(),
  summary: z.string().max(600).optional(),
  nextStep: z.string().max(600).optional(),
  checked: z.int().nonnegative().optional(),
  unavailable: z.int().nonnegative().optional(),
  evidence: z
    .array(
      z.strictObject({
        repo: z.string().min(1).max(160),
        sha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
        path: z.string().min(1).max(512),
        line: z.int().positive().optional(),
        terms: z.array(z.string().max(128)).max(32),
        exact: z.boolean(),
      }),
    )
    .max(8)
    .optional(),
})
export type SlackResearch = z.infer<typeof slackResearch>
// The receipt itself supplies the current message and native conversation.
// A history observation outside the admitted window has a timestamp but no
// local receipt. Never manufacture an Intake link for one.
const slackRoute = z.strictObject({
  workId: id,
  decision: z.enum(['create', 'continue', 'split', 'hold']),
  reason: z.enum([
    'root',
    'missing-root',
    'explicit',
    'project',
    'thread',
    'context-limit',
    'unavailable',
  ]),
  project: projectKey.optional(),
  projectSource: z.enum(['message', 'context', 'channel', 'assignment']).optional(),
  context: z
    .array(
      z.strictObject({
        id: id.optional(),
        messageTs: timestamp,
        // Earlier history-only receipts had no fingerprint. They cannot
        // establish that a fresh replay still has the original scope.
        fingerprint: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
        // Locate this history-only turn within the already screened
        // followupContext. Message text may itself contain blank lines.
        excerpt: z
          .strictObject({
            observed: observationKind,
            start: z.int().min(0).max(3999),
            end: z.int().positive().max(4000),
          })
          .optional(),
      }),
    )
    .max(32),
})
export type SlackRoute = z.infer<typeof slackRoute>
export const slackRequest = z.strictObject({
  ...message,
  id,
  routing: slackRoute.optional(),
  version,
  createdAt: z.number(),
  updatedAt: z.number(),
  status: z.enum(['pending', 'sending', 'sent', 'dismissed', 'unknown', 'failed']),
  reason: z.string(),
  reply: reply.optional(),
  // The original send and its provider outcome are immutable during owner review.
  // Older interrupted attempts retain their text but may lack the approval version.
  replyVersion: version.optional(),
  assessment: z
    .strictObject({
      observation,
      version,
      at: z.int().nonnegative(),
    })
    .optional(),
  automatic: z.boolean(),
  // Records the research mode. Only a live grant and the original run can send.
  agentQuestion: z.literal(true).optional(),
  // A fixed readiness answer follows one specific completed Board run.
  // An investigation acknowledgment never carries this reference.
  readinessRunId: id.optional(),
  intent: slackIntent.optional(),
  deciding: z.boolean().optional(),
  suggestion: reply.optional(),
  check: z.enum(['ping', 'help']).optional(),
})
// Join the independently versioned investigation only in the owner's view.
export type SlackRequest = z.infer<typeof slackRequest> & {
  research?: SlackResearch
  resolved?: boolean
  userLabels?: Record<string, string>
  delegated?: boolean
  boardQueued?: boolean
}

export function needsSlackCheck(request: SlackRequest) {
  return request.status === 'unknown' && !request.assessment
}

// Closing the delivery check lets the owner finish private work independently.
// Only status === 'sent' represents confirmation from Slack.
export function slackCheckClosed(request: SlackRequest) {
  return request.status === 'sent' || (request.status === 'unknown' && !!request.assessment)
}

// Ignore labels embedded in Slack text. Only the installation's directory
// supplies names, and only for display. Keep the message and IDs intact.
export const slackUserTag = /<@([UW][A-Z0-9]{1,63})(?:\|[^<>\r\n]+)?>/g
export function slackDisplayText(text: string, userLabels?: Record<string, string>) {
  return text.replace(slackUserTag, (_, id: string) => '@' + (userLabels?.[id] || 'teammate'))
}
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
  z.strictObject({ type: z.literal('slack.monitor'), enabled: z.boolean(), expected: id }),
  z.strictObject({ type: z.literal('slack.recover'), ...slackLocation, expected: id }),
  z.strictObject({ type: z.literal('slack.workspace'), enabled: z.boolean(), expected: id }),
  z.strictObject({ type: z.literal('slack.agentReplies'), enabled: z.boolean(), expected: id }),
  z.strictObject({ type: z.literal('slack.research'), id, version }),
  z.strictObject({ type: z.literal('slack.resolve'), id, version, runId: id }),
  z.strictObject({ type: z.literal('slack.reply'), id, version, text: reply }),
  z.strictObject({
    type: z.literal('slack.assess'),
    id,
    version,
    replyVersion: version.optional(),
    // Exact evidence, not a new draft. Do not trim or normalize this value.
    text: z.string().min(1).max(slackReplyLimit),
    observation,
  }),
  z.strictObject({ type: z.literal('slack.dismiss'), id, version }),
  z.strictObject({ type: z.literal('slack.allow'), id }),
  z.strictObject({ type: z.literal('slack.revoke'), id }),
])
export type SlackCommand = z.infer<typeof slackCommand>
