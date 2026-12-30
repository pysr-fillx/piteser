import { z } from 'zod'
import { SetupError } from '@piteser/core'
import { runCli, type RunCli } from '@piteser/core/cli'
import { repositoryName } from '@piteser/core/github'

export type GitHubSettings = Readonly<{
  repositories: readonly string[]
  organizations?: readonly string[]
}>

export function readGitHubSettings(env: NodeJS.ProcessEnv): GitHubSettings | undefined {
  function names(value?: string) {
    return value?.trim()
      ? [...new Set(value.split(',').map((name) => name.trim().toLowerCase()))]
      : []
  }
  const repositories = names(env.PITESER_GITHUB_REPOSITORIES)
  const organizations = names(env.PITESER_GITHUB_ORGANIZATIONS)
  if (!repositories.length && !organizations.length) return
  if (!repositories.every((name) => repositoryName.safeParse(name).success))
    throw new SetupError('Set PITESER_GITHUB_REPOSITORIES to comma-separated owner/repo names.')
  if (!organizations.every((org) => /^[a-z0-9][a-z0-9-]{0,38}$/.test(org)))
    throw new SetupError('Set PITESER_GITHUB_ORGANIZATIONS to comma-separated organization names.')
  return { repositories, organizations }
}

const repository = z.object({
  id: z.int().positive(),
  full_name: repositoryName,
  default_branch: z.string().min(1),
})

export class GitHubError extends Error {
  readonly status: number
  readonly retryAt: number
  constructor(response: Response) {
    super('GitHub request failed.')
    this.status = response.status
    const after = Number(response.headers.get('retry-after'))
    const reset =
      response.headers.get('x-ratelimit-remaining') === '0'
        ? Number(response.headers.get('x-ratelimit-reset')) * 1000
        : 0
    this.retryAt = Math.max(
      Number.isFinite(after) && after > 0 ? Date.now() + after * 1000 : 0,
      Number.isFinite(reset) ? reset : 0,
      response.status === 429 ? Date.now() + 60_000 : 0,
    )
  }
}

export type GitHubGet = (path: string, signal: AbortSignal, etag?: string) => Promise<Response>

export function ghApi(run: RunCli = runCli): GitHubGet {
  return async (path, signal, etag) => {
    const result = await run(
      'gh',
      [
        'api',
        '--hostname',
        'github.com',
        '--method',
        'GET',
        '--include',
        '--header',
        'Accept: application/vnd.github+json',
        '--header',
        'X-GitHub-Api-Version: 2026-03-10',
        ...(etag ? ['--header', 'If-None-Match: ' + etag] : []),
        path,
      ],
      signal,
    )
    // gh api --include writes the status line, headers and body to stdout.
    // gh exits nonzero on 304. Only a complete HTTP response can override
    // that failure, and no diagnostics or authentication material are logged.
    const separator = /\r?\n\r?\n/.exec(result.stdout)
    const status = Number(/^HTTP\/[\d.]+\s+(\d{3})\b/.exec(result.stdout)?.[1])
    if (!separator || !status || (result.failed && status < 400 && status !== 304))
      throw new Error('GitHub CLI request failed.')
    const headers = new Headers()
    for (const line of result.stdout.slice(0, separator.index).split(/\r?\n/)) {
      const colon = line.indexOf(':')
      const name = line.slice(0, colon).toLowerCase()
      if (
        ['link', 'etag', 'retry-after', 'x-ratelimit-remaining', 'x-ratelimit-reset'].includes(name)
      )
        headers.append(name, line.slice(colon + 1).trim())
    }
    const body = status === 200 ? result.stdout.slice(separator.index + separator[0].length) : null
    return new Response(body, { status, headers })
  }
}

export type Repository = z.infer<typeof repository>

// Use a complete fresh listing each cycle. Removed repositories fall out of
// the polling set without deleting history. Never follow provider-supplied URLs.
export async function discover(
  settings: GitHubSettings,
  signal: AbortSignal,
  get: GitHubGet,
  failed: (error: unknown, index: number) => void,
) {
  const targets = new Map<string, Repository | undefined>()
  for (const name of settings.repositories) targets.set(name.toLowerCase(), undefined)
  for (const [index, org] of (settings.organizations ?? []).entries()) {
    try {
      const repos: Repository[] = []
      for (let page = 1; ; page++) {
        const response = await get(
          '/orgs/' + org + '/repos?type=all&sort=full_name&direction=asc&per_page=100&page=' + page,
          signal,
        )
        if (response.status !== 200) throw new GitHubError(response)
        const rows = z.array(repository).parse(await response.json())
        for (const repo of rows) {
          if (repo.full_name.split('/')[0]?.toLowerCase() !== org.toLowerCase())
            throw new Error('Unexpected repository owner.')
          repos.push(repo)
        }
        if (!/rel="next"/.test(response.headers.get('link') ?? '')) break
        if (!rows.length) throw new Error('Incomplete organization listing.')
      }
      if (!repos.length) throw new Error('No visible repositories.')
      for (const repo of repos) targets.set(repo.full_name.toLowerCase(), repo)
    } catch (error) {
      if (signal.aborted) break
      failed(error, index)
      if (error instanceof GitHubError && error.retryAt > Date.now()) break
    }
  }
  return targets
}

export function githubClient(name: string, signal: AbortSignal, get: GitHubGet) {
  const root = '/repos/' + repositoryName.parse(name)
  const pages = new Map<string, { etag: string; items: unknown[]; more: boolean }>()
  let repoId: number | undefined

  async function request(path: string, etag?: string) {
    signal.throwIfAborted()
    const response = await get(path, signal, etag)
    if (response.status !== 200 && !(etag && response.status === 304))
      throw new GitHubError(response)
    return response
  }

  async function open(listed?: Repository) {
    const repo = listed ?? repository.parse(await (await request(root)).json())
    if (repo.full_name.toLowerCase() !== name.toLowerCase())
      throw new Error('Unexpected repository.')
    if (repoId !== repo.id) pages.clear()
    repoId = repo.id
    return {
      account: 'github.com',
      repo,
      async one<T>(path: string, schema: z.ZodType<T>) {
        return schema.parse(await (await request(root + '/' + path)).json())
      },
      async *list<T>(path: string, schema: z.ZodType<T>, cache = false) {
        for (let page = 1; ; page++) {
          // Never follow arbitrary provider URLs with CLI credentials. All
          // collections used here support numbered pages.
          const url =
            root + '/' + path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page
          // All ref pages are needed to distinguish deletions from pagination.
          // Other collections only keep a single page of normalized data.
          const cachePage = cache && (page === 1 || path === 'branches' || path === 'tags')
          const cached = cachePage ? pages.get(url) : undefined
          const response = await request(url, cached?.etag)
          let items: T[]
          let more: boolean
          if (cached && response.status === 304) {
            items = cached.items as T[]
            more = cached.more
          } else {
            const body: unknown = await response.json()
            const rows =
              path === 'actions/runs'
                ? z.object({ workflow_runs: z.array(z.unknown()) }).parse(body).workflow_runs
                : body
            items = z.array(schema).parse(rows)
            more = /rel="next"/.test(response.headers.get('link') ?? '')
            const etag = response.headers.get('etag')
            if (cachePage) {
              if (etag) pages.set(url, { etag, items, more })
              else pages.delete(url)
            }
          }
          signal.throwIfAborted()
          yield* items
          if (!more) break
        }
      },
    }
  }
  return { open }
}
export type GitHubApi = Awaited<ReturnType<ReturnType<typeof githubClient>['open']>>
