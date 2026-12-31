import { z } from 'zod'
import { sources, textStyles } from '@piteser/core'
import {
  awsDetails,
  awsKind,
  awsProfile,
  awsProgress,
  awsScope,
  awsStreams,
} from '@piteser/core/aws'
import { githubDetails, githubKind, repositoryName } from '@piteser/core/github'
import { notionDetails, notionKind, notionTarget } from '@piteser/core/notion'

export const periods = {
  '1h': { label: 'Last hour', minutes: 60 },
  '24h': { label: 'Last 24 hours', minutes: 1440 },
  '7d': { label: 'Last 7 days', minutes: 10080 },
  '30d': { label: 'Last 30 days', minutes: 43200 },
} as const
export const period = z.enum(['1h', '24h', '7d', '30d'])
export const filter = z.enum([
  'all',
  'dm',
  'mention',
  'files',
  'timer',
  'manual',
  ...githubKind.options,
  ...awsKind.options,
  ...notionKind.options,
])
export const grouping = z.enum(['day', 'content', 'conversation'])
export type Grouping = z.infer<typeof grouping>
export const contentType = z.enum(['all', 'messages', 'photos', 'documents'])
export type ContentType = z.infer<typeof contentType>
export function isPhoto(type?: string, name?: string) {
  if (type && type.toLowerCase() !== 'application/octet-stream') return /^image\//i.test(type)
  return /\.(avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)$/i.test(name ?? '')
}
export const source = z.enum(sources)
export type Source = z.infer<typeof source>
// All is a read-only view. Stored events must still identify a real source.
export const view = z.enum(['all', ...source.options])
export type View = z.infer<typeof view>
export const viewNames = {
  all: 'All',
  slack: 'Slack',
  telegram: 'Telegram',
  github: 'GitHub',
  aws: 'AWS',
  notion: 'Notion',
  timer: 'Timer',
  manual: 'Manual',
} as const
const entry = { id: z.uuid(), text: z.string().trim().min(1).max(4000) }
export const submission = z.discriminatedUnion('source', [
  z.strictObject({ ...entry, source: z.literal('manual') }),
  z.strictObject({
    ...entry,
    source: z.literal('timer'),
    delaySeconds: z
      .int()
      .min(1)
      .max(86400 * 365),
  }),
])
export type Submission = z.infer<typeof submission>
export const scheduled = z.object({ ...entry, dueAt: z.int().nonnegative() })
export const request = z
  .object({
    source: view,
    repo: repositoryName.optional(),
    target: awsScope.optional(),
    root: z.guid().toLowerCase().optional(),
    range: period.optional(),
    kind: filter.default('all'),
    q: z.string().max(200).default(''),
    group: grouping.optional(),
    content: contentType.optional(),
    room: z.coerce.number().int().positive().optional(),
    thread: z
      .string()
      .regex(/^\d{1,12}\.\d{1,9}$/)
      .optional(),
    before: z.coerce.number().int().positive().optional(),
  })
  .refine(
    (p) =>
      (!p.target || p.source === 'aws') &&
      (!p.repo || p.source === 'github') &&
      (!p.root || p.source === 'notion') &&
      (p.kind === 'all' ||
        p.source === 'all' ||
        ((p.source === 'github') === githubKind.safeParse(p.kind).success &&
          (p.source === 'aws') === awsKind.safeParse(p.kind).success &&
          (p.source === 'notion') === notionKind.safeParse(p.kind).success)) &&
      (!p.group || p.source === 'slack' || p.source === 'telegram') &&
      (!p.content || p.group === 'content') &&
      (!p.room || p.group !== undefined) &&
      (!p.thread || (p.group === 'conversation' && p.source === 'slack' && p.room !== undefined)),
  )
export type RequestParams = z.output<typeof request>
const count = z.int().nonnegative()
const attachment = z.object({
  ref: z.string(),
  name: z.string().optional(),
  type: z.string().optional(),
  size: count.optional(),
})
const profile = z.object({
  id: z.string(),
  name: z.string().optional(),
  username: z.string().optional(),
})
const entity = z.object({
  type: z.enum(textStyles),
  offset: count,
  length: z.int().positive(),
  url: z.string().optional(),
})
export const receipt = z.object({
  source,
  seq: z.int().positive(),
  kind: z.enum([
    'dm',
    'mention',
    'timer',
    'manual',
    ...githubKind.options,
    ...awsKind.options,
    ...notionKind.options,
  ]),
  aws: awsDetails.optional(),
  github: githubDetails.optional(),
  notion: notionDetails.optional(),
  eventId: z.string(),
  accountId: z.string(),
  channelId: z.string(),
  threadId: z.string(),
  messageId: z.string(),
  senderId: z.string(),
  senderLabel: z.string().optional(),
  senderKind: z.enum(['owner', 'human', 'bot', 'system']),
  receivedAt: count,
  occurredAt: count.nullable(),
  text: z.string(),
  translationKey: z.string().optional(),
  profiles: z.array(profile).optional(),
  entities: z.array(entity).max(256).optional(),
  attachments: z.array(attachment),
  replyCount: count.optional(),
})
export type Receipt = z.infer<typeof receipt>
export const awsFeed = awsProgress.omit({ at: true }).extend({
  target: awsScope,
  profile: awsProfile,
  stream: z.enum(Object.keys(awsStreams) as (keyof typeof awsStreams)[]),
})
export const notionFeed = notionTarget.extend({ id: z.guid() })
export const snapshot = z.object({
  sample: z.record(z.string(), z.string()).nullable(),
  ready: z.boolean(),
  now: count,
  messages: z.array(receipt),
  repositories: z.array(repositoryName).optional(),
  awsFeeds: z.array(awsFeed).optional(),
  notionTargets: z.array(notionFeed).optional(),
  totals: z.record(contentType, count).optional(),
  timers: z.array(scheduled),
  next: z.int().positive().nullable(),
})
export type Snapshot = z.infer<typeof snapshot>

const availability = z.enum(['available', 'missing', 'setup', 'timeout', 'unknown'])
export type Availability = z.infer<typeof availability>
export const providerSnapshot = z.strictObject({
  sample: z.boolean(),
  checkedAt: count,
  codex: availability,
  eopay: availability,
})
export type ProviderSnapshot = z.infer<typeof providerSnapshot>
