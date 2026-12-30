import assert from 'node:assert/strict'
import { browserResults } from '../../ops/browser-results.mts'
import { scenario } from '../harness.ts'

export default scenario('browser-results', async (sim) => {
  const parent = 'a'.repeat(40)
  const head = 'b'.repeat(40)
  const tested = 'c'.repeat(40)
  const tree = 'd'.repeat(40)
  const sha = 'e'.repeat(40)
  const repo = { id: 1509878906 }
  const run = {
    id: 101,
    repository: repo,
    head_repository: repo,
    workflow_id: 466634821,
    path: '.github/workflows/ci.yml',
    head_sha: head,
    event: 'pull_request',
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success',
    updated_at: new Date(sim.now()).toISOString(),
  }
  const jobs = Object.entries({ webkit: 12, chromium: 3 }).flatMap(([browser, count]) =>
    Array.from({ length: count }, (_, i) => ({
      name: browser + ' ' + (i + 1) + '/' + count,
      run_id: run.id,
      conclusion: 'success',
      steps: [{ name: 'Exercise chat and Work at ' + tested, conclusion: 'success' }],
    })),
  )
  sim.step('PR finished', { head, tested, jobs: jobs.length })
  await sim.advance(30_000)
  const pull = {
    base: { ref: 'main', repo, sha: parent },
    head: { repo, sha: head },
    merged_at: new Date(sim.now()).toISOString(),
    merge_commit_sha: sha,
  }
  const merge = { sha: tested, tree: { sha: tree }, parents: [{ sha: parent }, { sha: head }] }
  const checkout = { sha, tree, parent }
  const evidence = new Map<string, unknown>([
    ['commits/' + sha + '/pulls', [pull]],
    [
      'actions/workflows/ci.yml/runs?head_sha=' + head + '&event=pull_request&per_page=1',
      { workflow_runs: [run] },
    ],
    ['actions/runs/101/jobs?per_page=100', { total_count: jobs.length, jobs }],
    ['git/commits/' + tested, merge],
  ])
  async function push(label: string, expected = false) {
    const requests: string[] = []
    const result = await browserResults(checkout, async (path) => {
      requests.push(path)
      if (!evidence.has(path)) throw new Error('Provider unavailable')
      return structuredClone(evidence.get(path))
    })
    sim.step(label, { requests, result })
    assert.equal(result.matched, expected, label)
    if (expected) assert.deepEqual(result, { matched: true, tested, tree, runId: 101 })
  }

  await push('squash with exactly the tested files', true)
  checkout.tree = head
  await push('changed content on main')
  checkout.tree = tree
  merge.parents[0]!.sha = sha
  await push('base advanced since the PR check')
  merge.parents[0]!.sha = parent
  pull.head.repo = { id: 123 }
  await push('fork')
  pull.head.repo = repo
  run.event = 'workflow_dispatch'
  await push('manual run')
  run.event = 'pull_request'
  run.run_attempt++
  await push('partial rerun')
  run.run_attempt--
  run.conclusion = 'failure'
  await push('failed PR')
  run.conclusion = 'success'

  const shard = sim.choose(jobs)
  shard.conclusion = 'skipped'
  await push('green workflow with a skipped shard')
  shard.conclusion = 'success'
  const step = shard.steps[0]!
  step.conclusion = 'skipped'
  await push('green shard with a skipped browser step')
  step.conclusion = 'success'
  step.name = 'Exercise chat and Work at ' + head
  await push('mixed checkouts')
  step.name = 'Exercise chat and Work at ' + tested
  const lost = jobs.pop()!
  await push('incomplete jobs page')
  jobs.push(jobs[0]!)
  await push('duplicate shard replaces a missing shard')
  jobs.pop()
  jobs.push(lost)
  evidence.delete('git/commits/' + tested)
  await push('merge commit lookup unavailable')
  evidence.set('git/commits/' + tested, merge)
  await push('evidence available again', true)
  await sim.advance(6 * 60 * 60 * 1000)
  await push('expired results')
})
