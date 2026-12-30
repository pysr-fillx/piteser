import assert from 'node:assert/strict'
import type { ReadGitHub } from '@piteser/agent/releases'
import type { ReleaseProject } from '@piteser/core/releases'

export const sha = 'a'.repeat(40)
export const other = 'b'.repeat(40)
export const published = '2026-12-29T10:00:00Z'
const success = { status: 'completed', conclusion: 'success' }

export function fixture(key: ReleaseProject = 'cashmine') {
  const cash = key === 'cashmine'
  const tag = cash ? 'v2026.12.29.2' : 'v0.4.86'
  const repository = cash
    ? { id: 1176638382, full_name: 'Cashmine-ai/cashmine' }
    : { id: 1208990170, full_name: 'FillX-io/fillx-trading-terminal' }
  const lanes = cash
    ? [
        {
          id: 305248830,
          file: 'deploy-backend-production',
          job: 'verify-rollout',
          step: 'Published release API is ready',
        },
        {
          id: 243536633,
          file: 'deploy-dashboard',
          job: 'deploy',
          step: 'Deploy to Cloudflare Pages',
        },
      ]
    : [
        {
          id: 270206598,
          file: 'deploy-production',
          job: 'verify-production',
          step: 'Record verified deploy baseline',
        },
      ]
  const runs = lanes.map(({ id, file }, i) => ({
    id: 10 + i,
    workflow_id: id,
    path: '.github/workflows/' + file + '.yml',
    event: 'release',
    head_branch: tag,
    head_sha: sha,
    run_attempt: 2,
    repository,
    head_repository: { ...repository },
    created_at: '2026-12-29T10:00:02Z',
    ...success,
  }))
  const jobs = lanes.map(({ job, step }, i) => ({
    run_id: 10 + i,
    run_attempt: 2,
    head_sha: sha,
    name: job,
    ...success,
    steps: [{ name: step, ...success }],
  }))
  const release = {
    id: 123,
    tag_name: tag,
    draft: false,
    prerelease: false,
    published_at: published,
    body: '## Highlights\n- The dashboard keeps your place when you return.\n\n## Rollback\n- Private details.',
  }
  const ref = { object: { type: 'commit', sha } }
  const requests: string[] = []
  const read: ReadGitHub = async (path) => {
    requests.push(path)
    if (path === 'actions/runs?event=release&per_page=20') return { workflow_runs: runs }
    if (path === 'releases/tags/' + tag) return release
    if (path === 'git/ref/tags/' + tag) return ref
    if (path === 'git/tags/' + other) return { object: { type: 'commit', sha } }
    const index = runs.findIndex(
      (run) =>
        path === 'actions/runs/' + run.id + '/attempts/' + run.run_attempt + '/jobs?per_page=100',
    )
    assert.ok(index >= 0, path)
    return { jobs: [jobs[index]] }
  }
  return { read, release, tag, runs, jobs, ref, requests }
}
