import timers from 'node:timers/promises'
import { z } from 'zod'
import { SetupError, type Connector, type Checkpoints, type Ingest } from '@piteser/core'
import {
  discover,
  ghApi,
  githubClient,
  GitHubError,
  type GitHubGet,
  type GitHubSettings,
  type GitHubApi,
} from './client.ts'
import { checkpoint, overlap, receipt, type Poll } from './activity.ts'
import { references, releases } from './code.ts'
import { issues, changes, pulls, comments } from './discussions.ts'
import { deployments, workflows } from './delivery.ts'

export { ghApi, readGitHubSettings, type GitHubSettings, type GitHubGet } from './client.ts'

const streams = {
  issues,
  changes,
  pulls,
  comments: comments(false),
  inline: comments(true),
  branches: references('branch'),
  tags: references('tag'),
  workflows,
  deployments,
  releases,
} satisfies Record<string, Poll>
const interval = 90_000

export async function checkGitHub(settings: GitHubSettings, get = ghApi()) {
  const signal = new AbortController().signal
  try {
    const targets = await discover(settings, signal, get, (error) => {
      throw error
    })
    for (const [name, listed] of targets) await githubClient(name, signal, get).open(listed)
    return targets.size
  } catch {
    throw new SetupError(
      'GitHub CLI verification failed. Check gh auth status, the CLI path and repository or organization access.',
    )
  }
}

async function capture(
  api: GitHubApi,
  key: string,
  read: Poll,
  ingest: Ingest,
  checkpoints: Checkpoints,
  signal: AbortSignal,
) {
  const { account, repo } = api
  const stream = repo.id + ':' + key
  const at = Date.now()
  const saved = checkpoints.read(account, repo.full_name, stream)
  const previous = saved === undefined ? { at: at - 86_400_000 + overlap } : checkpoint.parse(saved)
  // Pin the first lookback even if the first scan fails or the listener restarts.
  if (saved === undefined) checkpoints.write(account, repo.full_name, stream, previous)
  const next = await read(api, previous, (item) => {
    signal.throwIfAborted()
    ingest(receipt(api, item))
  })
  signal.throwIfAborted()
  checkpoints.write(account, repo.full_name, stream, { ...next, at })
}

type Options = { get?: GitHubGet; report?: (message: string) => void }
export function createGitHubConnector(
  settings: GitHubSettings,
  { get = ghApi(), report = console.error }: Options = {},
) {
  const controller = new AbortController()
  const { signal } = controller
  const clientFor = (name: string) => ({
    ...githubClient(name, signal, get),
    retries: new Map<string, { at: number; delay: number }>(),
  })
  const clients = new Map<string, ReturnType<typeof clientFor>>()
  let polling: Promise<void> | undefined

  async function poll(ingest: Ingest, checkpoints: Checkpoints) {
    while (!signal.aborted) {
      let resumeAt = 0
      const targets = await discover(settings, signal, get, (error, index) => {
        if (error instanceof GitHubError) resumeAt = error.retryAt
        report(
          'GitHub organization ' +
            (index + 1) +
            ' listing failed. Check gh sign-in and organization access.',
        )
      })
      for (const name of clients.keys()) if (!targets.has(name)) clients.delete(name)
      for (const [index, [name, listed]] of [...targets].entries()) {
        const client = clients.get(name) ?? clientFor(name)
        clients.set(name, client)
        if (signal.aborted || resumeAt > Date.now()) break
        // Isolate transient failures by repository and stream. A provider
        // rate limit, however, pauses all requests made by this connector.
        const { retries } = client
        const ready = (key: string) => (retries.get(key)?.at ?? 0) <= Date.now()
        function failure(error: unknown, stream: string) {
          if (signal.aborted) return
          if (error instanceof z.ZodError) ingest('invalid')
          if (error instanceof GitHubError) resumeAt = error.retryAt
          const delay = Math.min(900_000, (retries.get(stream)?.delay ?? interval) * 2)
          retries.set(stream, { at: Date.now() + delay, delay })
          const status = error instanceof GitHubError ? ' (HTTP ' + error.status + ')' : ''
          report(
            'GitHub repository ' +
              (index + 1) +
              ' ' +
              stream +
              ' poll failed' +
              status +
              '. Retrying from the last checkpoint.',
          )
        }
        if (!ready('connection')) continue
        let api: GitHubApi
        try {
          api = await client.open(listed)
          retries.delete('connection')
        } catch (error) {
          failure(error, 'connection')
          continue
        }
        for (const [key, read] of Object.entries(streams)) {
          if (signal.aborted || resumeAt > Date.now()) break
          if (!ready(key)) continue
          try {
            await capture(api, key, read, ingest, checkpoints, signal)
            retries.delete(key)
          } catch (error) {
            failure(error, key)
            if (error instanceof GitHubError && error.status === 401) break
          }
        }
      }
      const delay = Math.max(interval, resumeAt - Date.now())
      await timers.setTimeout(delay, undefined, { signal }).catch(() => {})
    }
  }

  return {
    source: 'github',
    async start(ingest, checkpoints) {
      polling ??= poll(ingest, checkpoints)
    },
    async stop() {
      controller.abort()
      await polling
    },
  } satisfies Connector
}
