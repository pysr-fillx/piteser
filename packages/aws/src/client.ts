import { z } from 'zod'
import { SetupError } from '@piteser/core'
import { awsAccount, awsProfile, awsRegion } from '@piteser/core/aws'
import { runCli, type RunCli } from '@piteser/core/cli'

export type Target = { profile: string; region: string }
export type AwsSettings = readonly Target[]

export function readAwsSettings(env: NodeJS.ProcessEnv): AwsSettings | undefined {
  const list = env.PITESER_AWS_TARGETS?.trim()
  if (!list) return
  return [...new Set(list.split(',').map((part) => part.trim()))].map((name) => {
    const at = name.lastIndexOf('@')
    const profile = name.slice(0, at)
    const region = name.slice(at + 1)
    if (
      at < 1 ||
      (profile !== '*' && !awsProfile.safeParse(profile).success) ||
      (region !== '*' && !awsRegion.safeParse(region).success)
    )
      throw new SetupError(
        'Set PITESER_AWS_TARGETS to profile@region entries. Use *@* for every profile and enabled region.',
      )
    return { profile, region }
  })
}

export class Denied extends Error {}

// The allowed operations are fixed in code. Event content and web input
// cannot select a command, profile, endpoint or region.
const commands = {
  identity: ['sts', 'get-caller-identity'],
  regions: ['ec2', 'describe-regions'],
  events: ['cloudtrail', 'lookup-events'],
  sessions: ['ssm', 'describe-sessions'],
  alarms: ['cloudwatch', 'describe-alarm-history'],
  clusters: ['ecs', 'list-clusters'],
  services: ['ecs', 'list-services'],
  describe: ['ecs', 'describe-services'],
} as const
type Command = keyof typeof commands
type Collection = Exclude<Command, 'identity' | 'regions' | 'describe'>
const token = z.object({ NextToken: z.string().min(1).nullish() })

export function awsClient(
  target: Target,
  signal: AbortSignal,
  run: RunCli,
  beforeLookup?: () => Promise<void>,
) {
  async function call(key: Command, options: string[] = []): Promise<unknown> {
    if (key === 'events') await beforeLookup?.()
    signal.throwIfAborted()
    const result = await run(
      'aws',
      [
        ...commands[key],
        '--profile',
        target.profile,
        ...(target.region === '*' ? [] : ['--region', target.region]),
        '--output',
        'json',
        '--no-cli-pager',
        '--no-cli-auto-prompt',
        ...options,
      ],
      signal,
    )
    signal.throwIfAborted()
    if (result.denied) throw new Denied()
    if (result.failed) throw new Error('AWS CLI failed.')
    return JSON.parse(result.stdout)
  }
  return {
    async identity() {
      return awsAccount.parse(await call('identity', ['--query', 'Account']))
    },
    async regions() {
      return z
        .array(awsRegion)
        .nonempty()
        .parse(await call('regions', ['--query', 'Regions[].RegionName']))
    },
    async describe(cluster: string, services: string[]) {
      return call('describe', [
        '--cluster',
        cluster,
        '--services',
        ...services,
        '--query',
        '{services: services[].{name:serviceName, events:events}, failures:failures[].reason}',
      ])
    },
    async *list<T>(key: Collection, options: string[], field: string, schema: z.ZodType<T>) {
      let next: string | undefined
      const seen = new Set<string>()
      do {
        // CLI pagination tokens belong to the CLI, not the underlying API.
        const body = await call(key, [
          ...options,
          '--page-size',
          '50',
          '--max-items',
          '50',
          ...(next ? ['--starting-token', next] : []),
        ])
        const page = z.record(z.string(), z.unknown()).parse(body)
        yield* z.array(schema).parse(page[field])
        next = token.parse(body).NextToken ?? undefined
        if (next && seen.has(next)) throw new Error('Repeated AWS page.')
        if (next) seen.add(next)
      } while (next)
    },
  }
}

export type AwsApi = ReturnType<typeof awsClient>

// The CLI prints one profile name per line, even when its default output is JSON.
// Discover them on every pass so new and removed profiles follow the CLI.
async function listProfiles(signal: AbortSignal, run: RunCli) {
  const response = await run(
    'aws',
    ['configure', 'list-profiles', '--no-cli-pager', '--no-cli-auto-prompt'],
    signal,
  )
  if (response.failed || response.denied) throw new Error('AWS profile discovery failed.')
  return [...new Set(response.stdout.split(/\r?\n/).filter(Boolean))]
}

export async function discoverAws(settings: AwsSettings, signal: AbortSignal, run: RunCli) {
  const profiles: string[] = []
  let unavailable = 0
  if (settings.some(({ profile }) => profile === '*')) {
    try {
      const names = await listProfiles(signal, run)
      if (!names.length) unavailable++
      for (const name of names) {
        if (awsProfile.safeParse(name).success) profiles.push(name)
        else unavailable++
      }
    } catch {
      unavailable++
    }
  }
  const requests = new Map<string, Target>()
  for (const target of settings) {
    for (const profile of target.profile === '*' ? profiles : [target.profile]) {
      requests.set(profile + '@' + target.region, { profile, region: target.region })
    }
  }
  const targets = new Map<string, Target & { account: string }>()
  for (const target of requests.values()) {
    if (signal.aborted) break
    try {
      const api = awsClient(target, signal, run)
      const account = await api.identity()
      const names = target.region === '*' ? await api.regions() : [target.region]
      for (const region of names) {
        targets.set(target.profile + '@' + region, { profile: target.profile, region, account })
      }
    } catch {
      // An expired sign-in or denied DescribeRegions for one profile
      // must not prevent reads through other profiles or explicit regions.
      unavailable++
    }
  }
  return { targets: [...targets.values()], unavailable }
}

export async function checkAws(settings: AwsSettings, run = runCli) {
  const { targets, unavailable } = await discoverAws(settings, new AbortController().signal, run)
  if (!targets.length || (unavailable && !settings.some(({ profile }) => profile === '*'))) {
    throw new SetupError(
      'AWS CLI verification failed. Check the CLI path, profile sign-in, region and region discovery permissions.',
    )
  }
  return {
    profiles: new Set(targets.map((target) => target.profile)).size,
    pairs: targets.length,
    unavailable,
  }
}
