import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { specialistContext } from '../packages/agent/src/specialist-context.ts'
import { searchProjects } from '../packages/agent/src/project-search.ts'
import { projectResearch } from '../packages/agent/src/research.ts'

const cash = 'cashmine-engineer'
const maintainer = 'cashmine-maintainer'
const fill = 'fillx-engineer'
const signal = new AbortController().signal
const profile = {
  profile: 'test-cash',
  accountId: '123456789012',
  role: 'ReadOnly',
  region: 'ap-southeast-1',
}
const identity = {
  Account: profile.accountId,
  Arn: 'arn:aws:sts::123456789012:assumed-role/ReadOnly/private-user',
}

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'piteser-specialists-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = (file: string, value: unknown) => {
    const path = join(dir, file)
    writeFileSync(path, JSON.stringify(value), { mode: 0o600 })
    return path
  }
  const gitAt = (path: string, ...args: string[]) =>
    execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: path,
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  function repo(name: string, label: string, extra: Record<string, string> = {}) {
    const path = join(dir, label)
    const git = (...args: string[]) => gitAt(path, ...args)
    mkdirSync(join(path, '.github/workflows'), { recursive: true })
    mkdirSync(join(path, 'src'))
    git('init', '-q')
    writeFileSync(join(path, '.github/workflows', label + '.yml'), 'name: build')
    writeFileSync(join(path, '.github/workflows/tokens.yml'), 'name: private')
    writeFileSync(join(path, '.github/workflows/deploy-123456789012.yml'), 'name: private')
    writeFileSync(
      join(path, 'src', label + '.ts'),
      '// one\n// Coinbase settlement hidden-line-value',
    )
    for (const [name, source] of Object.entries(extra)) {
      const file = join(path, 'src', name)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, source)
    }
    git('add', '-A')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture')
    const ref = git('rev-parse', 'HEAD')
    writeFileSync(join(path, 'src/dirty.ts'), 'Coinbase settlement')
    return { repo: name, path, ref }
  }
  return { dir, config, repo, gitAt }
}

test('Slack and specialist repository allowlists are independent and opt-in', async (t) => {
  const { dir, repo, config } = fixture(t)
  const first = repo('Cashmine-ai/private', 'owner-only', { 'owner.ts': 'Welcome panel' })
  const second = repo('Cashmine-ai/product', 'engineer', { 'engineer.ts': 'Welcome panel' })
  const mentions = config('projects.json', [first])
  const noAccess = specialistContext(dir)
  assert.deepEqual(noAccess.scopes[cash]?.repos, [])
  assert.doesNotMatch(await noAccess.read(cash, 'Welcome panel', signal), /owner|private/i)
  config('specialist-projects.json', [second])
  const context = specialistContext(dir)
  assert.deepEqual(context.scopes[cash]?.repos, [second.repo])
  assert.doesNotMatch(await context.read(cash, 'Welcome panel', signal), /owner|private/i)
  const result = await projectResearch(mentions)!('Welcome panel', signal)
  assert.deepEqual(
    result.hits.map((hit) => hit.repo),
    [first.repo],
  )
})

test('only configured specialists can see explicitly reviewed snapshots in the same repository', async (t) => {
  const { dir, repo, config, gitAt } = fixture(t)
  const project = repo('Cashmine-ai/product', 'stable')
  const git = (...args: string[]) => gitAt(project.path, ...args)
  writeFileSync(join(project.path, 'src/sender.ts'), 'const title = "Weekly analytics"')
  git('add', 'src/sender.ts')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Sender')
  const sha = git('rev-parse', 'HEAD')
  const ref = 'refs/piteser/reviewed/alerts'
  git('update-ref', ref, sha)
  const file = 'specialist-projects.json'
  const query = 'Find "Weekly analytics" on ' + ref
  config(file, [project])
  assert.doesNotMatch(await specialistContext(dir).read(cash, query, signal), /sender\.ts/)
  const extra = { ...project, reviewed: ['alerts', 'alerts'] }
  config(file, [extra])
  const context = specialistContext(dir)
  for (const id of [cash, maintainer]) {
    assert.deepEqual(context.scopes[id]?.repos, [project.repo])
    const output = await context.read(id, query, signal)
    const result = JSON.parse(output).git
    assert.equal(result.checked, 2)
    assert.equal(result.hits.length, 1)
    assert.equal(result.hits[0].path, 'src/sender.ts')
    assert.equal(result.hits[0].sha, sha)
    assert.equal(result.hits[0].reviewed, true)
    assert(!output.includes(ref))
    assert(!output.includes(project.path))
  }
  assert.doesNotMatch(await context.read(fill, query, signal), /sender\.ts/)
  const mentions = config('projects.json', [project])
  assert.deepEqual((await projectResearch(mentions)!(query, signal)).hits, [])
  assert.equal(projectResearch(config('projects.json', [extra])), undefined)
  for (const reviewed of [['../alerts'], ['alerts^{commit}'], [ref], ['a', 'b', 'c', 'd', 'e']]) {
    config(file, [{ ...project, reviewed }])
    assert.deepEqual(specialistContext(dir).scopes[cash]?.repos, [])
  }
  config(file, [{ ...project, reviewed: ['absent'] }])
  const result = JSON.parse(await specialistContext(dir).read(cash, query, signal)).git
  assert.equal(result.unavailable, 1)
  assert.deepEqual(result.hits, [])
})

test('server-side IDs bind specialists to committed projects in one organization', async (t) => {
  const { dir, repo, config } = fixture(t)
  const a = repo('Cashmine-ai/product', 'ledger')
  const b = repo('fillx-IO/desktop', 'terminal')
  config('specialist-projects.json', [
    a,
    b,
    { ...b, repo: 'Cashmine-ai-tools/another' },
    { ...b, repo: 'Cashmine-ai/app-123456789012' },
  ])
  const context = specialistContext(dir)
  assert.deepEqual(context.scopes, {
    [cash]: { repos: [a.repo], aws: false },
    [maintainer]: { repos: [a.repo], aws: false },
    [fill]: { repos: [b.repo], aws: false },
  })
  assert(!JSON.stringify(context.scopes).includes(dir))
  for (const id of ['CashMine Engineer', '__proto__', 'piteser', 'constructor', 'other'])
    assert.equal(await context.read(id, 'Read all projects', signal), '')
  for (const id of [cash, maintainer]) {
    const result = await context.read(
      id,
      'FillX-io/desktop repo: inspect Coinbase settlement',
      signal,
    )
    assert.match(result, /src\/ledger\.ts/)
    assert.ok(result.includes(a.ref))
    assert.match(result, /"line":2/)
    assert.match(result, /\.github\/workflows\/ledger\.yml/)
    assert.doesNotMatch(
      result,
      /hidden-line-value|terminal|tokens\.yml|dirty|fillx|another|123456789012/i,
    )
    assert(!result.includes(dir))
  }
  const fallback = await context.read(fill, 'How is this project organized?', signal)
  assert.match(fallback, /\.github\/workflows\/terminal.yml/)
  assert.match(fallback, /"roots":\["src"\]/)
  assert.ok(fallback.includes(b.ref))
  assert.doesNotMatch(fallback, /cashmine|ledger|tokens|hidden-line-value/i)
  await assert.rejects(context.read(fill, 'Coinbase', AbortSignal.abort()), { name: 'AbortError' })
})

test('engineering queries prioritize exchange-specific code and support single terms without changing Slack research', async (t) => {
  const { dir, repo, config } = fixture(t)
  const project = repo('Cashmine-ai/cashmine', 'coinbase', {
    'import.ts': '// first\nfunction publishCoinbaseEvents() { /* hidden-body */ }',
    'unrelated.ts': 'function handleEvent(event) { /* other app */ }',
    'feed.ts': 'startDataFeed()',
    'signal.ts': 'registerWebhooks()',
    'slack.ts': 'send to Slack',
    'other.ts': 'delivery via Telegram',
    'ci.ts': 'CI release tests',
    ...Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => ['chart' + i + '.ts', 'renderFuturesChart()']),
    ),
  })
  config('specialist-projects.json', [project])
  const query = 'How do Coinbase events reach CashMine?'
  const search = (text: string) =>
    searchProjects(text, [{ ...project, aliases: [] }], signal, 'specialist')
  const response = await specialistContext(dir).read(cash, query, signal)
  assert.doesNotMatch(response, /hidden-body|unrelated/)
  const { hits } = await search(query)
  assert.deepEqual(hits[0], {
    repo: project.repo,
    sha: project.ref,
    path: 'src/import.ts',
    line: 2,
    terms: ['coinbase', 'events'],
    exact: false,
  })
  assert.equal(hits[1]?.path, 'src/coinbase.ts')
  assert.deepEqual(
    (await search('webhooks')).hits.map((h) => h.path),
    ['src/signal.ts'],
  )
  assert.equal((await search('Check data feeds')).hits[0]?.path, 'src/feed.ts')
  assert.deepEqual(
    (await search('Slack')).hits.map((h) => h.path),
    ['src/slack.ts'],
  )
  assert.deepEqual((await search('CI release tests')).hits[0]?.terms, ['ci', 'release', 'test'])
  assert.equal((await search('Charts for futures')).hits.length, 8)
  const missing = await search('Investigate payback')
  assert.equal(missing.checked, 1)
  assert.deepEqual(missing.hits, [])
  assert.deepEqual(missing.overview?.[0]?.roots, ['src'])
  assert.deepEqual(await searchProjects(query, [{ ...project, aliases: [] }], signal), {
    checked: 0,
    unavailable: 0,
    hits: [],
  })
})

test('broad specialist searches rank application paths before sampling line evidence', async (t) => {
  const { repo } = fixture(t)
  const project = repo('FillX-io/terminal', 'terminal', {
    ...Object.fromEntries(
      Array.from({ length: 70 }, (_, i) => ['chart-' + i + '.ts', 'new TradingChart()']),
    ),
    'z.ts': 'connectTradingChartDataFeed()',
    'bundles/chart.js': 'connectTradingChartDataFeed()',
    'charting_library/vendor.js': 'connectTradingChartDataFeed()',
    'chart.1234abcd.js': 'connectTradingChartDataFeed()',
  })
  const result = await searchProjects(
    'How does the trading chart data feed reach FillX?',
    [{ ...project, aliases: [] }],
    signal,
    'specialist',
  )
  assert.equal(result.checked, 1)
  assert.equal(result.unavailable, 0)
  assert.deepEqual(result.overview?.[0]?.sample, { candidates: 71, inspected: 64 })
  assert.equal(result.hits.length, 8)
  assert.equal(result.hits[0]?.path, 'src/z.ts')
  assert.deepEqual(result.hits[0]?.terms, ['chart', 'trading', 'feed'])
})

test('engineers can request only pinned account metric alarm totals with no CLI input from the brief', async (t) => {
  const { dir, config } = fixture(t)
  config('specialist-aws.json', { [cash]: profile })
  const calls: string[][] = []
  const context = specialistContext(dir, async (args, abort) => {
    assert.equal(abort, signal)
    calls.push(args)
    return args[0] === 'sts'
      ? JSON.stringify(identity)
      : JSON.stringify(['OK', 'ALARM', 'OK', 'INSUFFICIENT_DATA'])
  })
  assert.deepEqual(context.scopes[cash], { repos: [], aws: true })
  assert.equal(context.scopes[fill]?.aws, false)
  assert.equal(context.scopes[maintainer]?.aws, false)
  for (const id of [maintainer, fill])
    assert.match(await context.read(id, 'CloudWatch', signal), /AWS unavailable/)
  assert.match(await context.read(cash, 'AWS', signal, false), /AWS unavailable/)
  await context.read(cash, 'Plan a refactor', signal)
  assert.equal(calls.length, 0)
  const output = await context.read(
    cash,
    'Check CloudWatch --profile other --endpoint-url http://invalid',
    signal,
  )
  const fixed = [
    '--profile',
    profile.profile,
    '--region',
    profile.region,
    '--output',
    'json',
    '--no-cli-pager',
    '--no-cli-auto-prompt',
  ]
  assert.deepEqual(calls, [
    ['sts', 'get-caller-identity', ...fixed],
    [
      'cloudwatch',
      'describe-alarms',
      '--alarm-types',
      'MetricAlarm',
      '--query',
      'MetricAlarms[].StateValue',
      ...fixed,
    ],
  ])
  assert.deepEqual(JSON.parse(output).aws, {
    region: profile.region,
    metricAlarms: { OK: 2, ALARM: 1, INSUFFICIENT_DATA: 1 },
  })
  assert.doesNotMatch(
    output + JSON.stringify(context.scopes),
    /123456789012|test-cash|ReadOnly|arn:|private-user|endpoint-url|other/,
  )
})

test('AWS checks fail closed on invalid configuration, wrong identities, aborts and CLI errors', async (t) => {
  const { dir, config } = fixture(t)
  const file = 'specialist-aws.json'
  for (const bad of [
    { [maintainer]: profile },
    { [cash]: { ...profile, profile: '--endpoint-url' } },
    { [cash]: { ...profile, role: '*' } },
    { [cash]: { ...profile, secret: 'ignored' } },
  ]) {
    config(file, bad)
    assert.equal(specialistContext(dir).scopes[cash]?.aws, false)
  }
  const path = config(file, { [cash]: profile })
  chmodSync(path, 0o644)
  assert.equal(specialistContext(dir).scopes[cash]?.aws, false)
  chmodSync(path, 0o600)
  for (const wrong of [
    { ...identity, Account: '000000000000' },
    { ...identity, Arn: identity.Arn.replace('ReadOnly', 'ReadOnlyAdmin') },
    { ...identity, Arn: identity.Arn.replace(profile.accountId, '000000000000') },
    { ...identity, Arn: 'arn:aws:iam::123456789012:user/private-user' },
  ]) {
    let calls = 0
    const probe = specialistContext(dir, async () => {
      calls++
      return JSON.stringify(wrong)
    })
    assert.match(await probe.read(cash, 'AWS', signal), /Unavailable/)
    assert.equal(calls, 1)
  }
  const controller = new AbortController()
  const cancelled = specialistContext(dir, async () => {
    controller.abort()
    return JSON.stringify(identity)
  })
  await assert.rejects(cancelled.read(cash, 'AWS', controller.signal), { name: 'AbortError' })
  for (const response of ['["private-alarm"]', 'not-json', null]) {
    const probe = specialistContext(dir, async ([service]) => {
      if (service === 'sts') return JSON.stringify(identity)
      if (response === null) throw new Error('private CLI failure')
      return response
    })
    const output = await probe.read(cash, 'AWS', signal)
    assert.match(output, /Unavailable/)
    assert.doesNotMatch(output, /private|not-json/)
  }
  rmSync(path)
  symlinkSync(config('other', { [cash]: profile }), path)
  assert.equal(specialistContext(dir).scopes[cash]?.aws, false)
})

test('only an opted-in CashMine Maintainer receives scoped production and GitHub evidence', async (t) => {
  const { dir, repo, config } = fixture(t)
  const file = 'cashmine-maintainer.json'
  const first = repo('Cashmine-ai/cashmine', 'cashmine')
  const instance = 'i-00000000000000000'
  const settings = { github: true, aws: { ...profile, cupInstanceId: instance } }
  const path = config(file, settings)
  const query = 'Coinbase Cup payback rate? --target i-other'
  const calls: string[][] = []
  let lookups = 0
  const context = () =>
    specialistContext(
      dir,
      async (args) => {
        calls.push(args)
        if (args[0] === 'sts') return JSON.stringify(identity)
        if (args[0] === 'ec2') return JSON.stringify([instance])
        if (args[0] === 'cloudwatch') return JSON.stringify(['OK'])
        throw Error('session failed with confidential output')
      },
      async () => {
        lookups++
        return {
          repo: first.repo,
          checkedAt: new Date().toISOString(),
          status: 'ok',
          items: [],
          searchUnavailable: true,
        }
      },
    )
  assert.equal(context().scopes[maintainer]?.cup, undefined)
  config('specialist-projects.json', [first])
  const initial = context()
  assert.deepEqual(initial.scopes[maintainer], {
    repos: [first.repo],
    github: true,
    aws: true,
    cup: true,
    privateResearch: false,
  })
  await initial.read(maintainer, query, signal, false, undefined, 'privateSlack')
  await initial.read(maintainer, query, signal, false)
  await initial.read(cash, query, signal, true, undefined, 'paired')
  await initial.read(fill, query, signal, true, undefined, 'paired')
  await initial.forReply!(maintainer, query, signal)
  assert.equal(calls.length, 0)
  assert.equal(lookups, 0)
  const checks: unknown[] = []
  const data = await initial.read(maintainer, query, signal, true, (c) => checks.push(c), 'paired')
  assert.equal(JSON.parse(data).github.status, 'ok')
  assert.equal(JSON.parse(data).cup.status, 'unavailable')
  assert.equal(JSON.parse(data).cup.stage, 'session')
  assert.equal(lookups, 1)
  assert.equal(calls.length, 3)
  assert.doesNotMatch(JSON.stringify(calls), /i-other/)
  assert.equal(checks.length, 1)
  assert.match(JSON.stringify(checks), /searchUnavailable/)
  assert.doesNotMatch(
    data + JSON.stringify(checks),
    /test-cash|test-user|i-0000|private-user|arn:|confidential/,
  )
  config(file, { ...settings, privateResearch: true })
  await context().read(maintainer, query, signal, false, undefined, 'privateSlack')
  assert.equal(lookups, 2)
  assert.equal(calls.length, 6)
  await context().read(maintainer, 'Coinbase API rate limits', signal, true, undefined, 'paired')
  assert.equal(calls.length, 6)
  const alarms = await context().read(
    maintainer,
    'AWS alarm counts',
    signal,
    true,
    undefined,
    'paired',
  )
  assert.equal(JSON.parse(alarms).aws.metricAlarms.OK, 1)
  assert.equal(calls.length, 8)
  const privateCounts = await context().read(
    maintainer,
    'CloudWatch counts',
    signal,
    true,
    undefined,
    'privateSlack',
  )
  assert.equal(JSON.parse(privateCounts).aws.metricAlarms.OK, 1)
  config(file, settings)
  await context().read(maintainer, 'AWS counts', signal, true, undefined, 'privateSlack')
  await context().read(maintainer, 'AWS counts', signal, true)
  assert.equal(calls.length, 10)
  chmodSync(path, 0o644)
  assert.equal(context().scopes[maintainer]?.aws, false)
  chmodSync(path, 0o600)
  config(file, { ...settings, aws: { ...profile, cupInstanceId: '--target something' } })
  assert.equal(context().scopes[maintainer]?.aws, false)
  rmSync(path)
  symlinkSync(config('fake', settings), path)
  assert.equal(context().scopes[maintainer]?.aws, false)
})
