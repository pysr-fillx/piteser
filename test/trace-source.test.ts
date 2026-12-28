import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { searchProjects, type Project } from '../packages/agent/src/project-search.ts'

const signal = new AbortController().signal
const request = 'Move “Weekly analytics” every Monday from Google Chat to Slack'
const reviewed = 'refs/piteser/reviewed/alerts'
const manifest = `{
  // Worker trigger. This comment is not the scheduler.
  "name": "orchid-reports",
  "main": "./src/worker.mjs",
  "triggers": { "crons": ["30 3 * * MON"] },
  "vars": { "name": "hidden-name", "CUSTOMER": "private-account", "URL": "https://private.invalid" },
}`
const job = {
  'jobs/wrangler.jsonc': manifest,
  'jobs/src/worker.mjs': `import { publish } from './post.mjs'
import { build } from './weekly.mjs'
import { chat } from './legacy.mjs'
export default {
  async fetch() { return chat() },
  async scheduled(event, env) {
    // chat()
    const text = build()
    await publish(text)
  }
}`,
  'jobs/src/post.mjs': `export async function publish(text) {
  const payload = { text, extra: "{" }
  await fetch('https://slack.com/api/chat.postMessage', { body: payload, token: 'private-token' })
}
export async function inactive() { return fetch('https://hooks.slack.com/services/private-hook') }`,
  'jobs/src/weekly.mjs':
    '// analytics\n'.repeat(40) + 'export function build() { return "Weekly analytics" }',
  'jobs/src/legacy.mjs': `export function chat() { return fetch("https://chat.googleapis.com/v1/spaces/private-url") }`,
}

function fixture(t: TestContext, files: Record<string, string>) {
  const path = mkdtempSync(join(tmpdir(), 'piteser-trace-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: path,
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  git('init', '-q')
  for (const [file, source] of Object.entries(files)) {
    mkdirSync(dirname(join(path, file)), { recursive: true })
    writeFileSync(join(path, file), source)
  }
  git('add', '-A')
  const commit = () =>
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-qm',
      'Snapshot',
    )
  commit()
  const project: Project = { repo: 'team/orchid', path, aliases: [] }
  return { git, project, commit, sha: git('rev-parse', 'HEAD') }
}

test('specialists follow the exact job through a reviewed commit beyond the broad search sample', async (t) => {
  const { git, project, commit, sha } = fixture(t, {
    ...job,
    'docs/runbook.md': 'Weekly analytics for Google Chat. Daily analytics and Telegram.',
    ...Object.fromEntries(
      Array.from({ length: 70 }, (_, i) => ['analytics/' + i + '.ts', 'analytics']),
    ),
  })
  git('update-ref', reviewed, sha)
  git('rm', '-qr', 'jobs')
  commit()
  mkdirSync(join(project.path, 'jobs'))
  writeFileSync(
    join(project.path, 'jobs/wrangler.jsonc'),
    manifest.replace('orchid-reports', 'dirty-source'),
  )
  const extra = { ...project, ref: reviewed }
  const result = await searchProjects(request, [project, extra], signal, 'specialist')
  assert.equal(result.checked, 2)
  assert.equal(result.unavailable, 0)
  assert.equal(result.overview?.[0]?.reviewed, true)
  assert.equal(result.overview?.[0]?.sample?.inspected, 64)
  assert.equal(result.hits[0]?.path, 'jobs/src/weekly.mjs')
  assert.equal(result.hits[0]?.exact, true)
  assert.equal(result.hits[0]?.reviewed, true)
  assert.deepEqual(result.traces, [
    {
      repo: project.repo,
      sha,
      reviewed: true,
      runtime: 'Cloudflare Worker',
      service: 'orchid-reports',
      cron: '30 3 * * MON',
      manifest: { path: 'jobs/wrangler.jsonc', line: 5 },
      entry: { path: 'jobs/src/worker.mjs', line: 6 },
      source: { path: 'jobs/src/weekly.mjs', line: 41 },
      delivery: { path: 'jobs/src/post.mjs', line: 3, method: 'Slack chat.postMessage' },
    },
  ])
  const unquoted = await searchProjects(
    'Find the weekly analytics sender',
    [extra],
    signal,
    'specialist',
  )
  assert.deepEqual(unquoted.traces, result.traces)
  const cadence = await searchProjects(
    'Find the analytics sent every Monday',
    [extra],
    signal,
    'specialist',
  )
  assert.deepEqual(cadence.traces, result.traces)
  assert.doesNotMatch(
    JSON.stringify(result),
    /private|CUSTOMER|payload|dirty-source|hidden-name|https:|triggers|post\.mjs:|\.git|\/tmp\//,
  )
  assert(!JSON.stringify(result).includes(project.path))
  const slack = await searchProjects(request, [project, extra], signal)
  assert.equal(slack.unavailable, 1)
  assert.equal(slack.traces, undefined)
  assert(!JSON.stringify(slack).includes(sha))
})

test('worker evidence requires a real title linked to scheduled code, without guessing a destination', async (t) => {
  const { project } = fixture(t, {
    'wrangler.toml': `name = 'flower-service'
main = 'worker.ts'
[triggers]
crons = ["15 2 * * 1"]
[vars]
name = 'private-name'`,
    'worker.ts': `export default {
      async fetch() { await fetch("https://hooks.slack.com/services/private-url") },
      async scheduled(event) {
        /* https://hooks.slack.com/services/private-url */
        console.log("https://hooks.slack.com/services/not-a-delivery")
        await notify("Daily billing")
      }
    }`,
    'unrelated.ts': 'Weekly analytics sent to Slack',
  })
  const search = (query: string) => searchProjects(query, [project], signal, 'specialist')
  assert.equal((await search(request)).traces, undefined)
  assert.equal((await search('billing')).traces, undefined)
  const job = (await search('Find "Daily billing"')).traces?.[0]
  assert.equal(job?.service, 'flower-service')
  assert.equal(job?.manifest.line, 4)
  assert.equal(job?.entry.line, 3)
  assert.equal(job?.delivery, undefined)
})

test('an unused export in a called module cannot supply job or delivery evidence', async (t) => {
  const { project } = fixture(t, {
    ...job,
    'jobs/src/weekly.mjs': `export function build() { return "Monthly billing" }
export function unused() { return "Weekly analytics" }`,
  })
  const result = await searchProjects(request, [project], signal, 'specialist')
  assert(result.hits.some((hit) => hit.exact))
  assert.equal(result.traces, undefined)
})

test('invalid manifests and unsafe paths cannot turn neighboring source or arbitrary settings into evidence', async (t) => {
  const bad = [
    manifest.replace('orchid-reports', 'xoxb-sensitive'),
    manifest.replace('orchid-reports', 'account-123456789012'),
    manifest.replace('30 3 * * MON', 'secret-value'),
    manifest.replace('30 3 * * MON', '30 3 * * MON", "0 9 * * *'),
    manifest.replace('./src/', '../src/'),
    manifest.replace('./src/', './secrets/'),
    manifest.slice(0, -1),
  ]
  const { project } = fixture(t, {
    'src/worker.mjs': 'export default { scheduled() { post("Weekly analytics") } }',
    ...Object.fromEntries(
      bad.flatMap((text, i) => [
        ['job' + i + '/wrangler.jsonc', text],
        [
          'job' + i + '/src/worker.mjs',
          'export default { scheduled() { post("Weekly analytics") } }',
        ],
        [
          'job' + i + '/secrets/worker.mjs',
          'export default { scheduled() { post("Weekly analytics") } }',
        ],
      ]),
    ),
  })
  const result = await searchProjects(request, [project], signal, 'specialist')
  assert.equal(result.checked, 1)
  assert.equal(result.traces, undefined)
  assert.doesNotMatch(JSON.stringify(result), /xoxb|123456789012|secret|private|https:/)
})

test('reviewed refs are specialist-only, bounded separately from primary repositories', async (t) => {
  const { git, project, sha } = fixture(t, { 'src/index.ts': 'hello' })
  git('update-ref', reviewed, sha)
  git('update-ref', reviewed + '-2/child', sha)
  const extra = { ...project, ref: reviewed }
  const result = await searchProjects(
    'Repository map',
    [...Array<Project>(12).fill(project), extra],
    signal,
    'specialist',
  )
  assert.equal(result.checked, 13)
  assert.equal(result.overview?.filter((item) => item.reviewed).length, 1)
  const invalid = await searchProjects(
    'Repository map',
    [{ ...project, ref: reviewed + '-2/child' }],
    signal,
    'specialist',
  )
  assert.equal(invalid.checked, 0)
  await assert.rejects(searchProjects(request, [extra], AbortSignal.abort(), 'specialist'), {
    name: 'AbortError',
  })
})
