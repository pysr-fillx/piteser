import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { searchProjects, type Project } from '../packages/agent/src/project-search.ts'

const signal = new AbortController().signal
const request =
  'Move “Weekly analytics” every Monday from Google Chat in "Orchid Analytics" to Slack. Keep keys in settings. List the workflow in our inventory.'

function checkout(t: TestContext, files: Record<string, string>, name = 'app') {
  const path = mkdtempSync(join(tmpdir(), 'piteser-project-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: path,
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  git('init', '-q')
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(dirname(join(path, file)), { recursive: true })
    writeFileSync(join(path, file), body)
  }
  git('add', '-A')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture')
  const project: Project = { repo: 'team/' + name, path, aliases: ['Orchid'] }
  return { project, git, sha: git('rev-parse', 'HEAD') }
}

test('ranks matching committed sources above docs, incidental topics and other transports', async (t) => {
  const { project, sha } = checkout(t, {
    '.github/workflows/report.yml':
      '# timed post\nname: Weekly analytics\nschedule:\n  - cron: "0 1 * * 1"\n# chat.googleapis.com',
    'docs/instructions.md': 'Weekly analytics on Monday in Google Chat',
    'test/report.test.ts': 'Weekly analytics posted to Google Chat',
    'infra/analytics.timer': 'Daily analytics\nOnCalendar=00:00',
    'infra/dashboard.yml': 'analytics',
    'other.ts': 'Orchid Analytics runs daily',
    'misc.ts': 'weekly schedule Monday inventory settings Google Chat',
  })
  const result = await searchProjects(request, [project], signal)
  assert.equal(result.checked, 1)
  assert.equal(result.unavailable, 0)
  assert.deepEqual(
    result.hits.filter((hit) => hit.exact).map((hit) => hit.path),
    ['.github/workflows/report.yml'],
  )
  const first = result.hits[0]!
  assert.equal(first.sha, sha)
  assert.equal(first.line, 2)
  for (const term of ['weekly analytics', 'weekly', 'google chat', 'schedule'])
    assert(first.terms.includes(term))
  assert(
    result.hits.some((hit) => hit.path === 'infra/analytics.timer' && hit.terms.includes('daily')),
  )
  assert(result.hits.some((hit) => hit.path === 'docs/instructions.md' && !hit.exact))
  assert(!result.hits.some((hit) => hit.path === 'misc.ts' || hit.path === 'infra/dashboard.yml'))
  assert.doesNotMatch(
    JSON.stringify(result),
    /inventory|settings|chat\.googleapis|Orchid|timed post/i,
  )
})

test('keeps refs pinned and ignores dirty, untracked, sensitive and unsafe filenames', async (t) => {
  const marker = 'Welcome panel'
  const { project, sha, git } = checkout(t, {
    'src/view.ts': '// Header\nconst title = "Welcome panel" // do-not-return-this',
    'secrets.env.ts': marker,
    'keys.yaml': marker,
    'src/weird\nname.ts': marker,
    'person@example.org.ts': marker,
    '.env': marker,
    '.gitattributes': '*.ts diff=demo',
  })
  git('update-ref', 'refs/remotes/origin/main', sha)
  git('rm', '-q', 'src/view.ts')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-qm',
    'Remove view',
  )
  const sentinel = join(project.path, 'invoked')
  git('config', 'diff.demo.textconv', 'touch "' + sentinel + '"')
  writeFileSync(join(project.path, 'extra.ts'), marker)
  writeFileSync(join(project.path, 'src/view.ts'), marker)
  const input =
    'Please fix typo in "Welcome panel". <@U123> --textconv --recurse-submodules $(false) https://example.invalid/tokendata'
  const result = await searchProjects(
    input,
    [{ ...project, ref: 'refs/remotes/origin/main' }],
    signal,
  )
  assert.equal(result.hits.length, 1)
  const [item] = result.hits
  assert(item?.exact)
  assert.equal(item.path, 'src/view.ts')
  assert.equal(item.sha, sha)
  assert.equal(item.line, 2)
  assert(!JSON.stringify(result).includes(project.path))
  assert.doesNotMatch(JSON.stringify(result), /do-not-return|U123|tokendata|textconv/)
  assert.deepEqual((await searchProjects(input, [project], signal)).hits, [])
  assert(!existsSync(sentinel))
})

test('bounds output, favors an explicit project and reports missing or invalid checkouts', async (t) => {
  const a = checkout(
    t,
    Object.fromEntries(
      Array.from({ length: 11 }, (_, i) => ['src/page' + i + '.tsx', 'Welcome panel']),
    ),
    'one',
  )
  const b = checkout(t, { 'page.tsx': 'Welcome panel' }, 'second')
  const result = await searchProjects(
    'In Second please correct “Welcome panel”',
    [
      a.project,
      b.project,
      { ...a.project, path: join(a.project.path, 'src') },
      { ...a.project, ref: '--help' },
    ],
    signal,
  )
  assert.equal(result.checked, 2)
  assert.equal(result.unavailable, 2)
  assert.equal(result.hits.length, 8)
  assert.equal(result.hits[0]?.repo, b.project.repo)
  assert(!JSON.stringify(result).includes(a.project.path))
  assert.deepEqual(
    await searchProjects('Contact <@UDAVE> or ada@example.org', [a.project], signal),
    { checked: 0, unavailable: 0, hits: [] },
  )
  await assert.rejects(searchProjects(request, [a.project], AbortSignal.abort()), {
    name: 'AbortError',
  })
})
