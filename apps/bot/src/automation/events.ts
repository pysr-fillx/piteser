import { z } from 'zod'
import { awsTarget } from '../tools/aws.ts'
import { repositoryName } from '../tools/github.ts'

export type EventScope = Readonly<{
  repository?: string
  accountId?: string
  region?: string
  alarmName?: string
}>
export type AutomationEvent = Readonly<{
  source: 'github' | 'aws'
  identity: string
  eventId: string
}>

const repository = z.object({ full_name: repositoryName.toLowerCase() })
const github = z.object({
  action: z.literal('completed'),
  repository,
  workflow_run: z.object({
    id: z.int().positive(),
    run_attempt: z.int().positive().default(1),
    status: z.literal('completed'),
    conclusion: z.literal('failure'),
    repository: repository.optional(),
  }),
})

const alarm = z.object({
  source: z.literal('aws.cloudwatch'),
  'detail-type': z.literal('CloudWatch Alarm State Change'),
  id: z.guid(),
  account: awsTarget.shape.accountId,
  region: awsTarget.shape.region,
  resources: z.tuple([z.string()]).optional(),
  detail: z.object({
    alarmName: z
      .string()
      .min(1)
      .max(255)
      .regex(/^[^\p{Cc}]+$/u),
    state: z.object({ value: z.literal('ALARM') }),
  }),
})

export function eventIdentity(source: AutomationEvent['source'], scope: EventScope) {
  if (source === 'github') return scope.repository?.toLowerCase() ?? null
  const { accountId, region, alarmName } = scope
  return accountId && region && alarmName ? [accountId, region, alarmName].join(':') : null
}

// Input is an operator-provided delivery, not a public webhook. Keep only the
// routing identity and stable id. Drop titles, job output, tags and alarm reasons.
export function parseEvent(payload: unknown, scope: EventScope): AutomationEvent | null {
  if (!payload || typeof payload !== 'object') return null
  if ('workflow_run' in payload) {
    if ('source' in payload || 'detail-type' in payload) return null
    const result = github.safeParse(payload)
    if (!result.success) return null
    const { repository, workflow_run: run } = result.data
    const identity = repository.full_name
    if (
      identity !== eventIdentity('github', scope) ||
      (run.repository && run.repository.full_name !== identity)
    )
      return null
    return { source: 'github', identity, eventId: run.id + ':' + run.run_attempt }
  }
  const result = alarm.safeParse(payload)
  if (!result.success) return null
  const { account, region, detail, id, resources } = result.data
  const identity = eventIdentity('aws', scope)
  if (
    !identity ||
    account !== scope.accountId ||
    region !== scope.region ||
    detail.alarmName !== scope.alarmName ||
    (resources &&
      resources[0] !== `arn:aws:cloudwatch:${region}:${account}:alarm:${detail.alarmName}`)
  )
    return null
  return { source: 'aws', identity, eventId: id.toLowerCase() }
}

// Validate persisted identifiers again before deriving a prompt. No text from
// the triggering message is placed in an instruction or used to select tools.
export function investigationPrompt({ source, eventId }: AutomationEvent) {
  if (source === 'github' && /^[1-9]\d{0,15}:[1-9]\d{0,15}$/.test(eventId)) {
    const [run, attempt] = eventId.split(':')
    return `Investigate failed GitHub Actions run ${run}, attempt ${attempt}. Cite available evidence and report gaps.`
  }
  if (source === 'aws' && z.guid().safeParse(eventId).success)
    return `Investigate the configured CloudWatch alarm for event ${eventId}. Cite available evidence and report gaps.`
  throw new Error('Invalid automation event identifier.')
}
