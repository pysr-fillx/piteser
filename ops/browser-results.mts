// Runs before npm install on the main runner. Only GitHub metadata is read.
// Nothing from the PR is downloaded or executed by this check.
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { isCommit, isRecord, repository, repositoryId, workflowId } from './releases.mts'

type Checkout = { sha: string; tree: string; parent: string }
type Read = (path: string) => Promise<unknown>

class Unverified extends Error {}
function requireMatch(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Unverified(reason)
}

function ownRepo(repo: unknown) {
  return isRecord(repo) && repo.id === repositoryId
}

// A successful workflow alone is insufficient. GitHub also counts skipped
// jobs as passing. Every shard must have executed against one merge commit.
function testedCommit(page: unknown, runId: number) {
  requireMatch(
    isRecord(page) && Array.isArray(page.jobs) && page.total_count === page.jobs.length,
    'Incomplete job list',
  )
  const jobs = page.jobs.filter(isRecord)
  const prefix = 'Exercise chat and Work at '
  let tested: string | undefined
  for (const [browser, count] of Object.entries({ webkit: 12, chromium: 3 })) {
    for (let index = 1; index <= count; index++) {
      const name = browser + ' ' + index + '/' + count
      const matches = jobs.filter((job) => job.name === name)
      const job = matches[0]
      requireMatch(
        matches.length === 1 &&
          job?.run_id === runId &&
          job.conclusion === 'success' &&
          Array.isArray(job.steps),
        'Missing or unsuccessful ' + name,
      )
      const steps = job.steps
        .filter(isRecord)
        .filter((step) => typeof step.name === 'string' && step.name.startsWith(prefix))
      const step = steps[0]
      const sha = typeof step?.name === 'string' && step.name.slice(prefix.length)
      requireMatch(
        steps.length === 1 &&
          step?.conclusion === 'success' &&
          isCommit(sha) &&
          (!tested || sha === tested),
        'Unverified checkout for ' + name,
      )
      tested = sha
    }
  }
  requireMatch(tested, 'No tested commit')
  return tested
}

async function verify({ sha, tree, parent }: Checkout, read: Read) {
  requireMatch(
    isCommit(sha) && isCommit(tree) && isCommit(parent),
    'Expected a single-parent main commit',
  )
  const pulls = await read('commits/' + sha + '/pulls')
  requireMatch(
    Array.isArray(pulls) && pulls.length === 1 && isRecord(pulls[0]),
    'No unique merged PR',
  )
  const { base, head, merged_at, merge_commit_sha } = pulls[0]
  requireMatch(
    merge_commit_sha === sha &&
      typeof merged_at === 'string' &&
      isRecord(base) &&
      ownRepo(base.repo) &&
      base.ref === 'main' &&
      base.sha === parent &&
      isRecord(head) &&
      ownRepo(head.repo) &&
      isCommit(head.sha),
    'PR does not match this main push',
  )

  const runs = await read(
    'actions/workflows/ci.yml/runs?head_sha=' + head.sha + '&event=pull_request&per_page=1',
  )
  requireMatch(isRecord(runs) && Array.isArray(runs.workflow_runs), 'Missing workflow runs')
  const run: unknown = runs.workflow_runs[0]
  requireMatch(
    isRecord(run) &&
      typeof run.id === 'number' &&
      Number.isSafeInteger(run.id) &&
      run.id > 0 &&
      ownRepo(run.repository) &&
      ownRepo(run.head_repository) &&
      run.workflow_id === workflowId &&
      run.path === '.github/workflows/ci.yml' &&
      run.event === 'pull_request' &&
      run.head_sha === head.sha &&
      run.status === 'completed' &&
      run.conclusion === 'success' &&
      run.run_attempt === 1,
    'No successful first attempt for the PR head',
  )
  const finished = typeof run.updated_at === 'string' ? Date.parse(run.updated_at) : NaN
  requireMatch(
    finished <= Date.parse(merged_at) &&
      finished <= Date.now() &&
      Date.now() - finished <= 6 * 60 * 60 * 1000,
    'PR result expired or completed after merge',
  )

  const tested = testedCommit(await read('actions/runs/' + run.id + '/jobs?per_page=100'), run.id)
  const merge = await read('git/commits/' + tested)
  requireMatch(
    isRecord(merge) &&
      merge.sha === tested &&
      isRecord(merge.tree) &&
      merge.tree.sha === tree &&
      Array.isArray(merge.parents) &&
      merge.parents.length === 2 &&
      merge.parents[0]?.sha === parent &&
      merge.parents[1]?.sha === head.sha,
    'Tested merge parents or file tree differ from main',
  )
  return { runId: run.id, tested, tree }
}

export async function browserResults(checkout: Checkout, read: Read) {
  try {
    return { matched: true as const, ...(await verify(checkout, read)) }
  } catch (error) {
    return {
      matched: false as const,
      reason: error instanceof Unverified ? error.message : 'GitHub evidence unavailable',
    }
  }
}

async function main() {
  const env = process.env
  if (
    env.GITHUB_EVENT_NAME !== 'push' ||
    env.GITHUB_REF !== 'refs/heads/main' ||
    env.GITHUB_REPOSITORY !== repository ||
    !env.GH_TOKEN ||
    !env.GITHUB_OUTPUT
  )
    return

  const [sha, tree, parent] = execFileSync('git', ['show', '-s', '--format=%H%n%T%n%P', 'HEAD'], {
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
  if (!sha || sha !== env.GITHUB_SHA || !tree || !parent) return

  const signal = AbortSignal.timeout(12_000)
  const result = await browserResults({ sha, tree, parent }, async (path) => {
    const response = await fetch(`https://api.github.com/repos/${repository}/${path}`, {
      headers: { accept: 'application/vnd.github+json', authorization: 'Bearer ' + env.GH_TOKEN },
      redirect: 'error',
      signal,
    })
    if (!response.ok) throw new Unverified('GitHub returned HTTP ' + response.status)
    return response.json()
  })
  const runs = `https://github.com/${repository}/actions/runs`
  const summary = result.matched
    ? `Reusing all browser shards from [run ${result.runId}](${runs}/${result.runId}) for merge ${result.tested} and tree ${result.tree}.`
    : 'Running all browser shards. ' + result.reason
  console.log(summary)
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary + '\n')
  if (result.matched) appendFileSync(env.GITHUB_OUTPUT, 'matched=true\n')
}

if (import.meta.main) await main()
