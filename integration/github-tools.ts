import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runCommand } from '../apps/bot/src/tools/command.ts'
import { githubTools } from '../apps/bot/src/tools/github.ts'

const target = { repository: 'Org/Repo' }
const signal = new AbortController().signal
const sha = 'a'.repeat(40)
const root = 'https://api.github.com/repos/org/repo/'
const status = { id: 10, name: 'Deploy', status: 'completed', conclusion: 'failure' }
const run = { ...status, head_sha: sha, run_attempt: 2 }
const step = { name: 'Update service', conclusion: 'failure' }

test('GitHub returns only summaries for one repository, including failed steps and commit checks', async () => {
  const paths: string[] = []
  const tools = githubTools(target, async (program, args, passed) => {
    assert.equal(program, 'gh')
    assert.equal(passed, signal)
    assert.deepEqual(args.slice(2), ['--hostname', 'github.com', '--method', 'GET'])
    assert.equal(args[0], 'api')
    paths.push(args[1]!)
    if (args[1]!.includes('/jobs'))
      return {
        total_count: 2,
        jobs: [
          {
            ...status,
            url: root + 'actions/jobs/10',
            steps: [step, { name: 'Build', conclusion: 'success' }],
          },
          { ...status, id: 11, conclusion: 'success', url: root + 'actions/jobs/11' },
        ],
      }
    if (args[1]!.includes('/check-runs'))
      return {
        total_count: 1,
        check_runs: [{ ...status, url: root + 'check-runs/10', output: { text: 'untrusted' } }],
      }
    return {
      total_count: 12,
      workflow_runs: [{ ...run, repository: { full_name: 'ORG/Repo' }, actor: 'private' }],
    }
  })
  const [list, jobs, checks] = tools
  assert.deepEqual(list!.definition.resource, {
    connection: { integration: 'github', id: 'org' },
    id: 'org/repo',
  })
  assert.deepEqual(await list!.prepare({})(signal), { runs: [run], truncated: true })
  assert.deepEqual(await jobs!.prepare({ runId: 10 })(signal), {
    jobs: [{ id: 10, name: 'Deploy', conclusion: 'failure', steps: [step] }],
    truncated: false,
  })
  assert.equal(checks!.definition.permission, 'github.checks.read')
  assert.deepEqual(await checks!.prepare({ sha })(signal), { checks: [status], truncated: false })
  assert.deepEqual(paths, [
    'repos/org/repo/actions/runs?per_page=10',
    'repos/org/repo/actions/runs/10/jobs?per_page=50',
    'repos/org/repo/commits/' + sha + '/check-runs?per_page=20',
  ])
})

test('GitHub rejects misplaced and invalid responses without interpreting failures as empty lists', async () => {
  for (const repository of ['org/..', 'org/other/repo', '{owner}/repo', 'org/repo?target=bad'])
    assert.throws(() => githubTools({ repository }))
  let output: unknown = { total_count: 0, workflow_runs: [] }
  const [list, jobs, checks] = githubTools(target, async () => output)
  assert.deepEqual(await list!.prepare({})(signal), { runs: [], truncated: false })
  assert.throws(() => list!.prepare({ repo: 'org/other' }))
  for (const runId of [-1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1, '1/../2'])
    assert.throws(() => jobs!.prepare({ runId }))
  assert.throws(() => checks!.prepare({ sha: 'main' }))
  output = { message: 'denied' }
  await assert.rejects(list!.prepare({})(signal))
  output = { total_count: 1, workflow_runs: [{ ...run, repository: { full_name: 'other/repo' } }] }
  await assert.rejects(list!.prepare({})(signal), /repository/)
  output = {
    total_count: 1,
    jobs: [{ ...status, url: 'https://api.github.com/repos/other/repo/actions/jobs/10' }],
  }
  await assert.rejects(jobs!.prepare({ runId: 10 })(signal), /repository/)
  output = {
    total_count: 1,
    check_runs: [{ ...status, url: root + 'check-runs/10', name: 'Authorization: Bearer hidden' }],
  }
  assert.deepEqual(await checks!.prepare({ sha })(signal), {
    checks: [{ ...status, name: '[redacted]' }],
    truncated: false,
  })
  await assert.rejects(list!.prepare({})(AbortSignal.abort()), { name: 'AbortError' })
})

test('the command adapter runs a local fake CLI without inheriting host secrets or exposing diagnostics', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-cli-env-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await writeFile(
    join(directory, 'gh'),
    `#!${process.execPath}
    if (process.argv[2] === 'bad') {console.error('sensitive');process.exit(1)}
    if (process.argv[2] !== 'POST') console.log(JSON.stringify({
      inherited: Boolean(process.env.PITESER_TEST_KEY), value: process.argv[2]
    }))
  `,
    { mode: 0o700 },
  )
  const old = process.env
  process.env = { ...old, PATH: directory, PITESER_TEST_KEY: 'fixture' }
  try {
    assert.deepEqual(await runCommand('gh', ['$HOME'], signal), {
      value: '$HOME',
      inherited: false,
    })
    assert.equal(await runCommand('gh', ['POST'], signal), null)
    await assert.rejects(runCommand('gh', ['bad'], signal), {
      message: 'gh did not return a usable response.',
    })
  } finally {
    process.env = old
  }
})
