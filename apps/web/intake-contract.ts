import { z } from 'zod'
import type { Source } from '@piteser/core'
import { awsKind, awsRegion } from '@piteser/core/aws'
import { githubKind, repositoryName } from '@piteser/core/github'
import { requestFields } from '@piteser/core/request'

const id = z.int().positive()
const line = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[^\p{Cc}]+$/u)
// New ingestion sources require an explicit scope and privacy review here.
export const intakeSources = [
  'slack',
  'telegram',
  'github',
  'aws',
  'timer',
  'manual',
] as const satisfies readonly Source[]
export const intakeKinds = {
  github: githubKind.options,
  aws: awsKind.options,
  slack: ['dm', 'mention'],
  telegram: ['dm'],
  manual: ['manual'],
  timer: ['timer'],
} as const

export const intakeScope = z
  .strictObject({
    source: z.enum(intakeSources),
    target: line,
    kind: line,
    includeText: z.boolean(),
  })
  .refine(({ source, target, kind }) => {
    const kinds: readonly string[] = intakeKinds[source]
    if (kind !== '*' && !kinds.includes(kind)) return false
    switch (source) {
      case 'github':
        return (
          repositoryName.safeParse(target).success ||
          /^[A-Za-z\d][A-Za-z\d-]{0,38}\/\*$/.test(target)
        )
      case 'aws': {
        const [account, region, ...extra] = target.split('@')
        return (
          extra.length === 0 &&
          /^\d{12}$/.test(account!) &&
          (region === '*' || awsRegion.safeParse(region).success)
        )
      }
      case 'telegram':
      case 'slack':
        return !target.startsWith('personal/') && /^[\w.:-]{1,128}\/[\w.:-]{1,128}$/.test(target)
      default:
        return target === 'local'
    }
  })
export type IntakeScope = z.infer<typeof intakeScope>

export const intakePolicy = z.strictObject({
  project: line.max(80),
  instructions: z.string().trim().min(1).max(1800),
  scopes: z.array(intakeScope).min(1).max(40),
  hourlyLimit: z.int().min(1).max(600),
})
export type IntakePolicy = z.infer<typeof intakePolicy>

const reason = z.string().trim().min(1).max(360)
export const intakeDecision = z.discriminatedUnion('action', [
  z.strictObject({ action: z.enum(['ignore', 'watch', 'notify', 'escalate']), reason }),
  z.strictObject({ action: z.literal('propose'), reason, description: requestFields.description }),
  z.strictObject({
    action: z.literal('link'),
    reason,
    workId: id,
    role: z.enum(['context', 'evidence']),
  }),
])
export type IntakeDecision = z.infer<typeof intakeDecision>

const target = { id, version: id }
export const intakeCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), policy: intakePolicy }),
  z.strictObject({ action: z.literal('edit'), ...target, policy: intakePolicy }),
  z.strictObject({ action: z.enum(['enable', 'pause', 'remove']), ...target }),
  z.strictObject({ action: z.enum(['useful', 'dismiss', 'apply', 'retry']), id }),
  z.strictObject({ action: z.literal('promote'), id, description: requestFields.description }),
])
export type IntakeCommand = z.infer<typeof intakeCommand>
export const intakeFilter = z.enum([
  'review',
  'all',
  'watch',
  'ignore',
  'propose',
  'link',
  'notify',
  'escalate',
  'failed',
  'pending',
])
export type IntakeFilter = z.infer<typeof intakeFilter>
export const intakeQuery = z.object({
  filter: intakeFilter.default('review'),
  before: z.coerce.number().int().positive().optional(),
  policy: z.coerce.number().int().positive().optional(),
})

const decisionRow = z.object({
  id,
  project: z.string(),
  model: z.string(),
  at: z.int(),
  action: z.enum([
    'ignore',
    'watch',
    'propose',
    'link',
    'notify',
    'escalate',
    'failed',
    'pending',
    'cancelled',
  ]),
  reason: z.string(),
  requestId: id.nullable(),
  workId: id.nullable(),
  workTitle: z.string().nullable(),
  role: z.enum(['context', 'evidence']).nullable(),
  feedback: z.enum(['useful', 'dismiss', 'apply', 'promote']).nullable(),
  reviewedAt: z.int().nullable(),
  seq: id,
  source: z.enum(intakeSources),
  target: z.string(),
  kind: z.string(),
  preview: z.string(),
  related: z.array(id),
  canRetry: z.boolean(),
  canLink: z.boolean(),
})
export type IntakeRow = z.infer<typeof decisionRow>
const savedPolicy = z.object({
  ...target,
  policy: intakePolicy,
  enabled: z.boolean(),
  model: z.string().nullable(),
  pending: z.int(),
  used: z.int(),
})
export type SavedPolicy = z.infer<typeof savedPolicy>
export const intakePage = z.object({
  sample: z.boolean(),
  paired: z.boolean(),
  model: z.string().nullable(),
  review: z.int(),
  next: id.nullable(),
  policies: z.array(savedPolicy),
  rows: z.array(decisionRow),
})
export const intakeOptions = z.object({
  projects: z.array(z.string()),
  targets: z.array(z.object({ source: z.enum(intakeSources), target: z.string() })),
})
export type IntakePage = z.infer<typeof intakePage>
