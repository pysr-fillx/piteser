import { defineTool, type Tool } from '@piteser/core/tools'
import { z } from 'zod'
import { runCommand, type Command } from './command.ts'
import { excerpt } from './text.ts'

export const repositoryName = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9._-]{1,100}$/)
  .refine((name) => !/\/\.{1,2}$/.test(name))
const empty = z.strictObject({})
const id = z.int().positive()
const sha = z.string().regex(/^[a-fA-F0-9]{40}$/)
const runInput = z.strictObject({ runId: id })
const checkInput = z.strictObject({ sha })
const outcome = z.string().regex(/^[a-z_]{1,40}$/)
const step = z.object({
  name: z.string().transform((name) => excerpt(name, 120)),
  conclusion: outcome.nullable(),
})
const check = step.extend({ id, status: outcome })
const runs = z.object({
  total_count: z.int().nonnegative(),
  workflow_runs: z.array(
    check.extend({
      run_attempt: id,
      head_sha: sha,
      repository: z.object({ full_name: repositoryName }),
    }),
  ),
})
const jobs = z.object({
  total_count: z.int().nonnegative(),
  jobs: z.array(check.extend({ url: z.string(), steps: z.array(step).optional() })),
})
const checks = z.object({
  total_count: z.int().nonnegative(),
  check_runs: z.array(check.extend({ url: z.string() })),
})

function failed({ conclusion }: z.infer<typeof step>) {
  return conclusion === 'failure' || conclusion === 'timed_out' || conclusion === 'startup_failure'
}

export type GitHubTarget = { repository: string }

export function githubTools({ repository }: GitHubTarget, run: Command = runCommand): Tool[] {
  const repo = repositoryName.parse(repository).toLowerCase()
  const path = 'repos/' + repo
  const base = {
    resource: { connection: { integration: 'github', id: repo.split('/')[0]! }, id: repo },
    permission: 'github.actions.read',
    effect: 'read',
  } as const

  // GitHub may redirect after a repository transfer. Verify the canonical
  // repository on the response before returning any of its fields.
  function verify(url: string, suffix: string) {
    if (url.toLowerCase() !== 'https://api.github.com/' + path + '/' + suffix)
      throw new Error('Unexpected GitHub repository.')
  }
  async function get(endpoint: string, signal: AbortSignal) {
    signal.throwIfAborted()
    return run(
      'gh',
      ['api', path + '/' + endpoint, '--hostname', 'github.com', '--method', 'GET'],
      signal,
    )
  }

  return [
    defineTool(
      {
        ...base,
        name: 'github_runs',
        description: 'List the ten latest GitHub Actions runs with commit SHAs and conclusions.',
        parameters: empty.toJSONSchema(),
      },
      (input) => empty.parse(input),
      async (_, signal) => {
        const page = runs.parse(await get('actions/runs?per_page=10', signal))
        return {
          runs: page.workflow_runs.slice(0, 10).map(({ repository, ...run }) => {
            if (repository.full_name.toLowerCase() !== repo)
              throw new Error('Unexpected GitHub repository.')
            return run
          }),
          truncated: page.total_count > Math.min(page.workflow_runs.length, 10),
        }
      },
    ),
    defineTool(
      {
        ...base,
        name: 'github_failed_jobs',
        description:
          'Read up to ten failed jobs and their first five failed steps from a GitHub Actions run.',
        parameters: runInput.toJSONSchema(),
      },
      (input) => runInput.parse(input),
      async ({ runId }, signal) => {
        const page = jobs.parse(await get('actions/runs/' + runId + '/jobs?per_page=50', signal))
        for (const job of page.jobs) verify(job.url, 'actions/jobs/' + job.id)
        const failures = page.jobs.filter(failed)
        return {
          jobs: failures.slice(0, 10).map(({ id, name, conclusion, steps }) => {
            return { id, name, conclusion, steps: steps?.filter(failed).slice(0, 5) ?? [] }
          }),
          truncated: page.total_count > page.jobs.length || failures.length > 10,
        }
      },
    ),
    defineTool(
      {
        ...base,
        name: 'github_checks',
        permission: 'github.checks.read',
        description: 'Read up to twenty GitHub checks for an exact commit SHA.',
        parameters: checkInput.toJSONSchema(),
      },
      (input) => checkInput.parse(input),
      async ({ sha }, signal) => {
        const page = checks.parse(await get('commits/' + sha + '/check-runs?per_page=20', signal))
        return {
          checks: page.check_runs.slice(0, 20).map(({ url, ...entry }) => {
            verify(url, 'check-runs/' + entry.id)
            return entry
          }),
          truncated: page.total_count > Math.min(page.check_runs.length, 20),
        }
      },
    ),
  ]
}
