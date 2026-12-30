import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { ProductionRelease, ReleaseProject } from '@piteser/core/releases'

const projects = {
  cashmine: {
    repo: 'Cashmine-ai/cashmine',
    id: 1176638382,
    tag: /^v\d{4}\.\d{2}\.\d{2}(?:[._]\d+)?$/,
    checks: [
      {
        workflow: 305248830,
        path: '.github/workflows/deploy-backend-production.yml',
        job: 'verify-rollout',
        step: 'Published release API is ready',
      },
      {
        workflow: 243536633,
        path: '.github/workflows/deploy-dashboard.yml',
        job: 'deploy',
        step: 'Deploy to Cloudflare Pages',
      },
    ],
  },
  fillx: {
    repo: 'FillX-io/fillx-trading-terminal',
    id: 1208990170,
    tag: /^v\d+\.\d+\.\d+$/,
    checks: [
      {
        workflow: 270206598,
        path: '.github/workflows/deploy-production.yml',
        job: 'verify-production',
        step: 'Record verified deploy baseline',
      },
    ],
  },
} as const

const id = z.int().positive()
const sha = z.string().regex(/^[a-f0-9]{40}$/)
const repository = z.object({ id, full_name: z.string() })
const run = z.object({
  id,
  workflow_id: id,
  run_attempt: id,
  path: z.string(),
  event: z.string(),
  repository,
  head_repository: repository.nullable(),
  head_sha: sha,
  head_branch: z.string().nullable(),
  status: z.string(),
  conclusion: z.string().nullable(),
  created_at: z.iso.datetime(),
})
const runs = z.object({ workflow_runs: z.array(run) })
const result = z.object({ name: z.string(), status: z.string(), conclusion: z.string().nullable() })
const jobs = z.object({
  jobs: z.array(
    result.extend({
      run_id: id,
      run_attempt: id,
      head_sha: sha,
      steps: z.array(result).optional(),
    }),
  ),
})
const release = z.object({
  id,
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  published_at: z.iso.datetime().nullable(),
  body: z.string().max(125000).nullable(),
})
const ref = z.object({ object: z.object({ type: z.string(), sha }) })

export type ReadGitHub = (path: string) => Promise<unknown>
export function github(
  key: ReleaseProject,
  access: { token?: string | undefined; binary?: string | undefined },
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): ReadGitHub {
  const token = access.token?.trim()
  const binary = access.binary
  const repo = 'repos/' + projects[key].repo + '/'
  if (!token) {
    if (!binary || !isAbsolute(binary)) throw new Error('GitHub access is not configured')
    return async (path) => {
      const { stdout } = await promisify(execFile)(
        binary,
        ['api', '--hostname', 'github.com', '--method', 'GET', repo + path],
        {
          env: {
            HOME: homedir(),
            PATH: '/usr/bin:/bin',
            GH_PROMPT_DISABLED: '1',
            GH_NO_UPDATE_NOTIFIER: '1',
          },
          timeout: 15000,
          signal,
          maxBuffer: 4 * 1024 * 1024,
        },
      )
      return JSON.parse(stdout)
    }
  }
  return async (path) => {
    const response = await transport('https://api.github.com/' + repo + path, {
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/vnd.github+json',
        'user-agent': 'piteser-releases',
      },
    })
    if (!response.ok) throw new Error('GitHub release check unavailable')
    return response.json()
  }
}

function succeeded(item: z.infer<typeof result>) {
  return item.status === 'completed' && item.conclusion === 'success'
}

// Anchor on the newest production run, including in-progress and failed runs.
// Never fall back to an older green release while a newer one is rolling out.
export async function verifiedRelease(
  key: ReleaseProject,
  read: ReadGitHub,
  since: number,
  seen: (tag: string, sha: string) => boolean = () => false,
): Promise<ProductionRelease | undefined> {
  const target = projects[key]
  const recent = runs
    .parse(await read('actions/runs?event=release&per_page=20'))
    .workflow_runs.filter((run) =>
      target.checks.some((check) => check.path === run.path || check.workflow === run.workflow_id),
    )
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id)
  const first = recent[0]
  if (
    !first ||
    !first.head_branch ||
    first.head_branch.length > 80 ||
    !target.tag.test(first.head_branch) ||
    Date.parse(first.created_at) <= since
  )
    return
  const { head_branch: tag, head_sha: commit } = first
  if (seen(tag, commit)) return
  for (const check of target.checks) {
    const match = recent.find(
      (run) => run.path === check.path || run.workflow_id === check.workflow,
    )
    if (
      !match ||
      match.path !== check.path ||
      match.workflow_id !== check.workflow ||
      match.event !== 'release' ||
      match.repository.id !== target.id ||
      match.head_repository?.id !== target.id ||
      match.repository.full_name !== target.repo ||
      match.head_repository.full_name !== target.repo ||
      match.head_branch !== tag ||
      match.head_sha !== commit ||
      match.status !== 'completed' ||
      match.conclusion !== 'success'
    )
      return

    // The run can be green when a rollout was superseded or classified as a no-op.
    const attempt = jobs.parse(
      await read(
        'actions/runs/' + match.id + '/attempts/' + match.run_attempt + '/jobs?per_page=100',
      ),
    )
    if (
      !attempt.jobs.some(
        (job) =>
          job.run_id === match.id &&
          job.run_attempt === match.run_attempt &&
          job.head_sha === commit &&
          job.name === check.job &&
          succeeded(job) &&
          job.steps?.some((step) => step.name === check.step && succeeded(step)),
      )
    )
      return
  }

  const notes = release.parse(await read('releases/tags/' + tag))
  if (
    notes.tag_name !== tag ||
    notes.draft ||
    notes.prerelease ||
    !notes.published_at ||
    Date.parse(notes.published_at) <= since ||
    notes.published_at > first.created_at
  )
    return

  // Resolve the actual tag. target_commitish can be a moving branch like main.
  let object = ref.parse(await read('git/ref/tags/' + tag)).object
  if (object.type === 'tag') object = ref.parse(await read('git/tags/' + object.sha)).object
  if (object.type !== 'commit' || object.sha !== commit) return
  return { id: notes.id, tag, sha: commit, body: notes.body ?? '' }
}
