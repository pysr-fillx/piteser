import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { InboundEvent } from '@piteser/core'
import type { AwsDetails, AwsKind, AwsStream } from '@piteser/core/aws'
import { Denied, type AwsApi } from './client.ts'

const name = z.string().min(1)
const timestamp = z
  .union([
    z.iso.datetime({ offset: true }).transform(Date.parse),
    z.number().transform((n) => Math.round(n * 1000)),
  ])
  .pipe(z.int().nonnegative())
const iso = (time: number) => new Date(time).toISOString().replace(/\.\d{3}Z$/, 'Z')
const hash = (s: string) => createHash('sha256').update(s).digest('hex')

type Activity = {
  kind: AwsKind
  id: string
  at: number
  actor?: string | undefined
  text: string
  details: AwsDetails
}
type Collect = (
  api: AwsApi,
  from: number,
  until: number,
  emit: (event: Activity) => void,
) => Promise<void>

export function receipt(account: string, region: string, event: Activity): InboundEvent {
  const { kind, details, actor, id, at, text } = event
  return {
    source: 'aws',
    kind,
    accountId: account,
    channelId: region,
    eventId: region + ':' + kind + ':' + id,
    senderId: actor || details.service,
    senderKind: 'system',
    occurredAt: at,
    messageId: id,
    threadId: details.service,
    text: text.slice(0, 4000),
    aws: details,
    attachments: [],
  }
}

const event = z.object({
  EventId: name,
  EventTime: timestamp,
  EventSource: name,
  EventName: name,
  ReadOnly: z.enum(['true', 'false']).optional(),
  Username: z.string().optional(),
  Resources: z.array(z.object({ ResourceName: z.string().optional() })).optional(),
  CloudTrailEvent: z.string().optional(),
})
const envelope = z.object({
  errorCode: z.string().optional(),
  readOnly: z.boolean().optional(),
  userIdentity: z
    .object({ arn: z.string().optional(), invokedBy: z.string().optional() })
    .nullish(),
  requestParameters: z.unknown().optional(),
})
const sessionAction = new Set(['StartSession', 'ResumeSession', 'TerminateSession'])

function trail(insight: boolean): Collect {
  return async (api, from, until, emit) => {
    const args = [
      '--start-time',
      iso(from),
      '--end-time',
      iso(until),
      ...(insight ? ['--event-category', 'insight'] : []),
    ]
    // No lookup-attribute filter. Include every management service and
    // operation visible in this account and region, including denied calls.
    for await (const row of api.list('events', args, 'Events', event)) {
      const service = row.EventSource
      const action = row.EventName
      const session = service === 'ssm.amazonaws.com' && sessionAction.has(action)
      const data = envelope.parse(row.CloudTrailEvent ? JSON.parse(row.CloudTrailEvent) : {})
      const resources = new Set<string>()
      for (const resource of row.Resources ?? [])
        if (resource.ResourceName) resources.add(resource.ResourceName)
      if (session) {
        const target = z.object({ target: name }).safeParse(data.requestParameters)
        if (target.success) resources.add(target.data.target)
      }
      emit({
        kind: insight ? 'aws_insight' : session ? 'aws_session' : 'aws_api',
        id: row.EventId,
        at: row.EventTime,
        actor: row.Username ?? data.userIdentity?.arn ?? data.userIdentity?.invokedBy,
        text: action,
        details: {
          service,
          action,
          resources: [...resources],
          errorCode: data.errorCode,
          readOnly: row.ReadOnly === undefined ? data.readOnly : row.ReadOnly === 'true',
        },
      })
    }
  }
}

const sessionRow = z.object({
  SessionId: name,
  Target: name,
  Status: name,
  Owner: z.string().optional(),
  StartDate: timestamp,
  EndDate: timestamp.nullish(),
})

function sessions(state: 'Active' | 'History'): Collect {
  return async (api, from, _until, emit) => {
    // History filtering uses start time. Include sessions already running at
    // the previous poll so a later termination is still recorded.
    const args = ['--state', state]
    if (state === 'History')
      args.push('--filters', 'key=InvokedAfter,value=' + iso(from - 86_400_000))
    for await (const row of api.list('sessions', args, 'Sessions', sessionRow)) {
      const at = row.EndDate ?? row.StartDate
      if (state === 'History' && at < from) continue
      emit({
        kind: 'aws_session',
        id: hash([row.SessionId, row.Status, at].join('/')),
        at,
        actor: row.Owner,
        text: 'Session ' + row.Status.toLowerCase(),
        details: {
          service: 'ssm.amazonaws.com',
          action: 'Session status',
          status: row.Status,
          resources: [row.Target],
        },
      })
    }
  }
}

const alarm = z.object({
  AlarmName: name,
  Timestamp: timestamp,
  HistoryItemType: name,
  HistoryData: z.string().optional(),
  AlarmType: z.string().optional(),
})
const alarms: Collect = async (api, from, until, emit) => {
  for await (const row of api.list(
    'alarms',
    [
      '--alarm-types',
      'MetricAlarm',
      'CompositeAlarm',
      '--start-date',
      iso(from),
      '--end-date',
      iso(until),
    ],
    'AlarmHistoryItems',
    alarm,
  )) {
    const state =
      row.HistoryItemType === 'StateUpdate' && row.HistoryData
        ? z
            .object({ newState: z.object({ stateValue: name }) })
            .safeParse(JSON.parse(row.HistoryData))
        : null
    emit({
      kind: 'aws_alarm',
      id: hash(JSON.stringify(row)),
      at: row.Timestamp,
      text: row.AlarmName,
      details: {
        service: 'cloudwatch.amazonaws.com',
        action: row.HistoryItemType,
        status: state?.success ? state.data.newState.stateValue : undefined,
        resources: [row.AlarmName],
      },
    })
  }
}

const arn = z
  .string()
  .regex(/^arn:[a-z0-9-]+:ecs:[a-z0-9-]+:\d{12}:(cluster|service)\/[a-zA-Z0-9_./-]+$/)
const serviceBatch = z.object({
  services: z.array(
    z.object({
      name,
      events: z.array(z.object({ id: name, createdAt: timestamp, message: z.string() })),
    }),
  ),
  failures: z.array(z.string()).nullish(),
})
const ecs: Collect = async (api, from, _until, emit) => {
  // Permissions can vary by cluster. Finish reading accessible clusters
  // before reporting an incomplete pass and retaining the old checkpoint.
  let denied = false
  let incomplete = false
  for await (const cluster of api.list('clusters', [], 'clusterArns', arn)) {
    const batch: string[] = []
    async function describe() {
      const services = batch.splice(0)
      const page = serviceBatch.parse(await api.describe(cluster, services))
      if (page.failures?.length || services.length !== page.services.length) incomplete = true
      for (const service of page.services) {
        for (const entry of service.events) {
          if (entry.createdAt < from) continue
          emit({
            kind: 'aws_ecs',
            id: entry.id,
            at: entry.createdAt,
            text: entry.message,
            details: {
              service: 'ecs.amazonaws.com',
              action: 'Service event',
              resources: [cluster.split('/').at(-1)!, service.name],
            },
          })
        }
      }
    }
    try {
      for await (const service of api.list(
        'services',
        ['--cluster', cluster],
        'serviceArns',
        arn,
      )) {
        batch.push(service)
        if (batch.length === 10) await describe()
      }
      if (batch.length) await describe()
    } catch (error) {
      if (!(error instanceof Denied)) throw error
      denied = true
    }
  }
  if (incomplete) throw new Error('Incomplete ECS results.')
  if (denied) throw new Denied()
}

export const collectors: Record<AwsStream, Collect> = {
  active: sessions('Active'),
  history: sessions('History'),
  alarms,
  ecs,
  insight: trail(true),
  management: trail(false),
}
