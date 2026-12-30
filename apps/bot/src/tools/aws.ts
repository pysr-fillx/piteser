import { defineTool, type Tool } from '@piteser/core/tools'
import { z } from 'zod'
import { runCommand, type Command } from './command.ts'
import { excerpt } from './text.ts'

const name = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,254}$/)
export const awsTarget = z.strictObject({
  profile: z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.@+=:-]{0,127}$/),
  accountId: z.string().regex(/^\d{12}$/),
  region: z.string().regex(/^[a-z]{2}-[a-z]+-\d+$/),
  cluster: name,
  service: name,
  logGroup: z.string().regex(/^[a-zA-Z0-9_./#-]{1,512}$/),
})
export type AwsTarget = z.infer<typeof awsTarget>
const empty = z.strictObject({})
const message = z.string().transform((value) => excerpt(value))
const count = z.int().nonnegative()
const identity = z.object({ Account: z.string() })
const response = z.object({
  failures: z.array(z.unknown()).max(0),
  services: z.tuple([
    z.object({
      serviceName: name,
      serviceArn: z.string().optional(),
      clusterArn: z.string().optional(),
      status: z.string().regex(/^[A-Z_]{1,40}$/),
      runningCount: count,
      desiredCount: count,
      events: z.array(
        z.object({
          createdAt: z.union([z.number(), z.iso.datetime({ offset: true })]).optional(),
          message,
        }),
      ),
    }),
  ]),
})
const logs = z.object({
  events: z.array(z.object({ timestamp: count, message })),
  nextToken: z.string().optional(),
})

export function awsTools(config: AwsTarget, run: Command = runCommand): Tool[] {
  const { profile, accountId, region, cluster, service, logGroup } = awsTarget.parse(config)
  const connection = { integration: 'aws', id: accountId } as const
  const ecs = 'arn:aws:ecs:' + region + ':' + accountId + ':'
  const clusterArn = ecs + 'cluster/' + cluster
  const serviceArn = ecs + 'service/' + cluster + '/' + service
  const groupArn = 'arn:aws:logs:' + region + ':' + accountId + ':log-group:' + logGroup
  const flags = ['--profile', profile, '--region', region, '--output', 'json', '--no-cli-pager']

  // Check the selected profile for every read and qualify the target by ARN.
  // An unexpected profile must never broaden an existing resource binding.
  async function query(args: string[], signal: AbortSignal) {
    signal.throwIfAborted()
    const caller = identity.parse(
      await run('aws', ['sts', 'get-caller-identity', ...flags], signal),
    )
    if (caller.Account !== accountId) throw new Error('Unexpected AWS account.')
    signal.throwIfAborted()
    return run('aws', [...args, ...flags], signal)
  }

  return [
    defineTool(
      {
        name: 'aws_service_events',
        permission: 'aws.ecs.read',
        effect: 'read',
        resource: { connection, id: ['ecs', region, cluster, service].join('/') },
        description: 'Inspect task counts and up to ten recent ECS service events.',
        parameters: empty.toJSONSchema(),
      },
      (input) => empty.parse(input),
      async (_, signal) => {
        const page = response.parse(
          await query(
            ['ecs', 'describe-services', '--cluster', clusterArn, '--services', serviceArn],
            signal,
          ),
        )
        const [entry] = page.services
        if (
          entry.serviceName !== service ||
          (entry.serviceArn && entry.serviceArn !== serviceArn) ||
          (entry.clusterArn && entry.clusterArn !== clusterArn)
        )
          throw new Error('Unexpected ECS service.')
        return {
          service,
          status: entry.status,
          running: entry.runningCount,
          desired: entry.desiredCount,
          events: entry.events.slice(0, 10),
          truncated: entry.events.length > 10,
        }
      },
    ),
    defineTool(
      {
        name: 'aws_logs',
        permission: 'aws.logs.read',
        effect: 'read',
        resource: { connection, id: ['logs', region, logGroup].join('/') },
        description:
          'Read the first page of up to ten CloudWatch log entries from the last fifteen minutes.',
        parameters: empty.toJSONSchema(),
      },
      (input) => empty.parse(input),
      async (_, signal) => {
        const end = Date.now()
        const page = logs.parse(
          await query(
            [
              'logs',
              'filter-log-events',
              '--log-group-identifier',
              groupArn,
              '--start-time',
              String(end - 15 * 60_000),
              '--end-time',
              String(end),
              '--limit',
              '10',
              '--no-paginate',
            ],
            signal,
          ),
        )
        return {
          events: page.events.slice(0, 10),
          truncated: !!page.nextToken || page.events.length > 10,
        }
      },
    ),
  ]
}
