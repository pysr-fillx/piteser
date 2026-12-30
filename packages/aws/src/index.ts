import timers from 'node:timers/promises'
import { z } from 'zod'
import type { Checkpoints, Connector, Ingest } from '@piteser/core'
import { awsProgress, awsStreams, type AwsStream } from '@piteser/core/aws'
import { runCli, type RunCli } from '@piteser/core/cli'
import {
  awsClient,
  discoverAws,
  Denied,
  type AwsApi,
  type AwsSettings,
  type Target,
} from './client.ts'
import { collectors, receipt } from './activity.ts'

export { checkAws, readAwsSettings, type AwsSettings } from './client.ts'

const interval = 90_000
const overlap = 15 * 60_000
const initial = 60 * 60_000
type Options = { run?: RunCli; report?: (line: string) => void }
export function createAwsConnector(
  settings: AwsSettings,
  { run = runCli, report = console.error }: Options = {},
) {
  const controller = new AbortController()
  const { signal } = controller
  let polling: Promise<void> | undefined

  async function capture(
    api: AwsApi,
    account: string,
    { profile, region }: Target,
    stream: AwsStream,
    ingest: Ingest,
    checkpoints: Checkpoints,
  ) {
    const key = profile + '/' + stream
    const now = Date.now()
    const write = (value: z.infer<typeof awsProgress>) =>
      checkpoints.write(account, region, key, value)
    try {
      const saved = checkpoints.read(account, region, key)
      const last = saved === undefined ? undefined : awsProgress.parse(saved)
      if (last?.status === 'denied' && now - last.checked < 15 * 60_000) return
      const at = last?.at ?? now - initial + overlap
      write({ at, checked: now, status: 'polling' })
      try {
        await collectors[stream](api, at - overlap, now, (event) => {
          signal.throwIfAborted()
          ingest(receipt(account, region, event))
        })
        signal.throwIfAborted()
        write({ at: now, checked: Date.now(), status: 'ok' })
      } catch (error) {
        if (signal.aborted) return
        const status = error instanceof Denied ? 'denied' : 'failed'
        write({ at, checked: Date.now(), status })
        if (error instanceof z.ZodError) ingest('invalid')
        report('AWS ' + awsStreams[stream] + ' read ' + status + '. Other streams continue.')
      }
    } catch {
      if (!signal.aborted) report('AWS checkpoint unavailable. Check the event database.')
    }
  }

  async function poll(ingest: Ingest, checkpoints: Checkpoints) {
    // LookupEvents allows two requests per account/Region per second,
    // including calls through different profiles for the same account.
    const nextLookup = new Map<string, number>()
    while (!signal.aborted) {
      const { targets, unavailable } = await discoverAws(settings, signal, run)
      if (signal.aborted) return
      if (unavailable)
        report(
          'AWS discovery could not verify ' +
            unavailable +
            ' profile or region selections. Check sign-ins and ec2:DescribeRegions. Retrying next cycle.',
        )
      const jobs: Array<() => Promise<void>> = []
      for (const target of targets) {
        const { account, region } = target
        const scope = account + '@' + region
        const api = awsClient(target, signal, run, async () => {
          const now = Date.now()
          const slot = Math.max(now, nextLookup.get(scope) ?? 0)
          nextLookup.set(scope, slot + 550)
          if (slot > now) await timers.setTimeout(slot - now, undefined, { signal })
        })
        for (const stream of Object.keys(collectors) as AwsStream[]) {
          jobs.push(() => capture(api, account, target, stream, ingest, checkpoints))
        }
      }
      // A busy CloudTrail page sequence must not prevent other feeds from
      // making progress. Bound the number of child processes even for @*.
      const worker = async () => {
        while (!signal.aborted) {
          const job = jobs.shift()
          if (!job) return
          await job()
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, worker))
      await timers.setTimeout(interval, undefined, { signal }).catch(() => {})
    }
  }

  return {
    source: 'aws',
    async start(ingest, checkpoints) {
      polling ??= poll(ingest, checkpoints)
    },
    async stop() {
      controller.abort()
      await polling
    },
  } satisfies Connector
}
