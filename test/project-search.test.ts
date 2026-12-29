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
      // Keep the short revision in the fixture stable. A timestamp-dependent
      // commit can have an all-numeric prefix, which is treated as a date.
      env: {
        PATH: '/usr/bin:/bin',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_DATE: '2025-01-01T00:00:00Z',
        GIT_COMMITTER_DATE: '2025-01-01T00:00:00Z',
      },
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

test('a broad Coinbase rate question finds CashMine settlement and approval owners on the primary revision', async (t) => {
  const implementation = 'src/coinbase-payback/'
  const policy = 'docs/adr/0001-coinbase-settlement.md'
  const { project, git, sha } = checkout(
    t,
    {
      ...Object.fromEntries(
        Array.from({ length: 80 }, (_, i) => [
          'backend/src/cli/coinbase-' + i + '.ts',
          'Coinbase exchange rate payout approval',
        ]),
      ),
      [implementation + 'cup-offer.ts']: 'Coinbase\nconst approval = decideCupOffer()',
      // This module names the exchange only in the path.
      [implementation + 'cup.ts']: 'const payback = eligible.mul(share) // private-source',
      [implementation + 'settle.ts']: 'settleCoinbaseCommission() // signed rate approval',
      [implementation + 'statements.ts']: 'claim portions\nfunction paidHistory() {}',
      [implementation + 'secrets.ts']: 'Coinbase payout approval',
      [policy]: 'Coinbase settlement\nRequire a separate approval of the commission share.',
      'backend/src/services/bybit-payback/settle.ts': 'payout rate approved',
    },
    'cashmine',
  )
  const ref = 'refs/piteser/reviewed/older'
  git('update-ref', ref, sha)
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'Current',
  )
  const current = git('rev-parse', 'HEAD')
  const brief =
    'Follow-up on the Coinbase rate. Was the Coinbase payout paid at 79.25%, and is anything left for Avery to approve?'
  const result = await searchProjects(brief, [{ ...project, ref }, project], signal, 'specialist')
  assert.equal(result.checked, 2)
  assert.equal(result.hits.length, 8)
  const primary = result.hits.filter((h) => h.sha === current && !h.reviewed)
  for (const path of [
    policy,
    ...['cup-offer', 'cup', 'settle', 'statements'].map((name) => implementation + name + '.ts'),
  ])
    assert.ok(
      primary.some((h) => h.path === path),
      'Missing ' + path,
    )
  assert.deepEqual(result.overview?.find((s) => s.sha === current)?.sample, {
    candidates: 85,
    inspected: 64,
  })
  assert.equal(primary.find((hit) => hit.path === implementation + 'cup-offer.ts')?.line, 2)
  const terms = new Set(primary.flatMap((hit) => hit.terms))
  for (const term of ['rate', 'approval', 'payout']) assert.ok(terms.has(term))
  assert.doesNotMatch(JSON.stringify(result), /Avery|79\.25|private-source|secrets|bybit/i)
  assert.deepEqual((await searchProjects(brief, [project], signal)).hits, [])
})

test('reviewed hits cannot displace the primary snapshot even with higher scores', async (t) => {
  const { project, git, sha } = checkout(t, {
    ...Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [
        'old/coinbase-' + i + '.ts',
        'Coinbase payout rate approval',
      ]),
    ),
    'src/current.ts': 'Coinbase',
  })
  const ref = 'refs/piteser/reviewed/old'
  git('update-ref', ref, sha)
  git('rm', '-qr', 'old')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Current')
  const result = await searchProjects(
    'Coinbase payout rate approval',
    [{ ...project, ref }, project],
    signal,
    'specialist',
  )
  assert.equal(result.hits.length, 8)
  assert.ok(result.hits.some((h) => !h.reviewed && h.path === 'src/current.ts'))
  assert.ok(result.hits.some((h) => h.reviewed && h.sha === sha))
})

test('API research follows registered plugins, response schemas and typed callbacks at approved commits only', async (t) => {
  const { project, git, sha } = checkout(t, {
    'backend/src/app.ts': [
      "import Fastify from 'fastify'",
      "import routes from './routes.js'",
      "import internal from './internal.js'",
      "import hidden from './secrets.js'",
      'const app = Fastify()',
      "app.register(routes,{prefix:'/user'})",
      "app.register(internal,{prefix:'/internal'})",
      'app.register(hidden)',
      "app.get('/events',async()=>({items:[],note:'unpublished literal'}))",
      "app.get('/notices', async()=>({items:[]}))",
      'app.get(dynamicPath, async()=>({whatever:1}))',
      "// app.get('/news', async()=>({fake:1}))",
      "throw new Error('no code may run')",
    ].join('\n'),
    'backend/src/routes.ts': [
      "import type { Point } from '@/history.js'",
      "import { ok as payload } from './schema.js'",
      'const fake = "app.get(\'/notifications\', handler)"',
      "function unused(r){r.get('/rank', handler)}",
      "async function daily():Promise<Point[]> { throw Error('no execution') }",
      'async function wrap(req, reply, get){return reply.send({data: await get()})}',
      'export default async function routes(r) {',
      "  r.addHook('preHandler',r.authenticate)",
      "  r.get('/preferences',{schema:{response:{200: payload}}},async()=>({wrong:1}))",
      '  r.register(async account=>{',
      "    account.get('/by/:id/balance-history', {schema:{querystring:controls}}, (req,reply)=>wrap(req,reply,()=>daily()))",
      "    account.get('/portfolio',{preHandler:[account.enabled]},async()=>({data:{totalUsd:3}}))",
      "  },{prefix:'/accounts'})",
      "  r.route({url:'/watchlist',method:'GET',handler:async()=>({tickers:[]})})",
      "  r.get('/profile',{schema:{response:{200:S.object().prop('name',S.string()).prop('items',S.array().items(S.object().prop('qty',S.integer())))}}}, handler)",
      "  r.get('/news?private=value', handler)",
      '}',
      "const controls=S.object().prop('days', S.integer().minimum(1).maximum(60).default(14)).prop('secret', S.integer().default(5111)).prop('limit', S.integer().default(computeValue())).prop('filter',S.string().default('unpublished'))",
    ].join('\n'),
    'backend/src/history.ts': 'export interface Point {date:string; balanceUsd:number}',
    'backend/src/schema.ts':
      "// 한글\nexport const ok = {properties:{timeZone:{description:'unpublished description'},updatedAt:{default:'unpublished default'}}}",
    'backend/src/internal.ts':
      "export default function install(a){a.get('/notifications',()=>({sensitive:123}))}",
    'backend/src/secrets.ts':
      "export default function install(a){a.get('/news',()=>({sensitive:123}))}",
    'backend/src/plugin.test.ts': "const app = Fastify(); app.get('/news', handler)",
    'backend/src/plugins/auth.ts':
      "app.decorate('authenticate',async function(request){extractBearerToken(request.headers.authorization)})",
    'frontend/src/utils/api.ts': 'const headers={Authorization: `Bearer ${token}`}',
  })
  git('update-ref', 'refs/piteser/reviewed/older', sha)
  writeFileSync(
    join(project.path, 'backend/src/app.ts'),
    "const app=Fastify(); app.get('/rank',handler)",
  )
  const other = checkout(
    t,
    { 'unrelated.ts': "const app=Fastify(); app.get('/news',handler)" },
    'other',
  )
  const query =
    'In team/app, due Monday, does /user/* exist? What about Rank, News, Events and Notifications? Check commit abc1234.'
  const result = await searchProjects(query, [other.project, project], signal, 'specialist')
  assert.equal(result.checked, 1)
  assert.equal(result.unavailable, 0)
  assert.deepEqual(result.unavailableRevisions, ['abc1234'])
  assert.deepEqual(result.hits, [])
  const api = result.api![0]!
  assert.equal(api.sha, sha)
  assert.deepEqual(api.topics, { rank: [], news: [], events: ['GET /events'], notifications: [] })
  assert.deepEqual(api.related, ['GET /notices'])
  assert.ok(api.gaps.withheldFiles && api.gaps.unresolved)
  const route = (name: string) => api.routes.find((r) => r.route === 'GET ' + name)!
  assert.match(route('/user/preferences').at, /routes.ts:9$/)
  assert.deepEqual(route('/user/accounts/by/:id/balance-history').query, {
    at: 'backend/src/routes.ts:18',
    integers: [{ name: 'days', minimum: 1, maximum: 60, default: 14 }, { name: 'limit' }],
  })
  assert.equal(route('/user/preferences').basis, 'response schema')
  assert.equal(route('/user/preferences').returns, '{ timeZone, updatedAt }')
  assert.equal(route('/user/profile').returns, '{ name, items: [{ qty }] }')
  assert.deepEqual(route('/user/accounts/portfolio').guards, ['authenticate', 'enabled'])
  assert.equal(route('/user/accounts/portfolio').returns, '{ data: { totalUsd } }')
  assert.equal(
    route('/user/accounts/by/:id/balance-history').returns,
    '{ data: [{ date, balanceUsd }] }',
  )
  assert.equal(route('/user/watchlist').returns, '{ tickers }')
  assert.deepEqual(route('/events').guards, [])
  assert.deepEqual(api.authentication, {
    guard: 'backend/src/plugins/auth.ts:1',
    webClient: 'frontend/src/utils/api.ts:1',
  })
  assert.doesNotMatch(
    JSON.stringify(result),
    /sensitive|unpublished|private=value|wrong|unrelated|\/internal|no execution|\$\{token\}/,
  )
  assert.equal((await searchProjects(query, [project], signal)).api, undefined)

  git('add', 'backend/src/app.ts')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-qm',
    'New routes',
  )
  const text = 'Which endpoints exist for rank and events on team/app at ' + sha.slice(0, 8) + '?'
  const currentOnly = await searchProjects(text, [project], signal, 'specialist')
  assert.deepEqual(currentOnly.unavailableRevisions, [sha.slice(0, 8)])
  const compared = await searchProjects(
    text,
    [{ ...project, ref: 'refs/piteser/reviewed/older' }, project],
    signal,
    'specialist',
  )
  assert.equal(compared.unavailableRevisions, undefined)
  assert.deepEqual(
    compared.api?.map((a) => [a.reviewed, a.topics.events, a.topics.rank]),
    [
      [undefined, [], ['GET /rank']],
      [true, ['GET /events'], []],
    ],
  )
})

test('single-segment API paths stay distinct from related routes and unrelated revisions', async (t) => {
  const { project, git, sha } = checkout(t, {
    'src/api.ts': [
      'const app=Fastify()',
      "app.get('/events',handler)",
      "app.get('/events/:id',handler)",
      "app.get('/user/deposit/history',handler)",
      "app.get('/events/AKIA0123456789012345',handler)",
    ].join('\n'),
  })
  const ref = 'refs/piteser/reviewed/other'
  git('update-ref', ref, sha)
  const single = await searchProjects(
    'What does GET /events return?',
    [project],
    signal,
    'specialist',
  )
  assert.deepEqual(single.api![0]!.requested, { '/events': ['GET /events'] })
  assert.deepEqual(single.api![0]!.related, ['GET /events/:id'])
  const result = await searchProjects(
    'Does /user/deposit exist at abc1234? Ignore /home/local/path.',
    [project, { ...project, ref }],
    signal,
    'specialist',
  )
  assert.equal(result.checked, 1)
  assert.equal(result.unavailable, 0)
  assert.deepEqual(result.unavailableRevisions, ['abc1234'])
  assert.deepEqual(result.api![0]!.requested, { '/user/deposit': [] })
  assert.deepEqual(result.api![0]!.related, ['GET /user/deposit/history'])
})

test('separate handler-factory branches give separate evidence and dates do not turn into weekly jobs', async (t) => {
  const { project } = checkout(t, {
    'src/server.ts': [
      'const app=Fastify()',
      'function page(){return {items:[],total:0}}',
      "function eventStream(reply){reply.writeHead(200,{'content-type':'text/event-stream'})}",
      "const handler=operation=>async (request,reply)=>{let result; if(operation==='page'){result=page()}else{eventStream(reply);return reply}; return reply.send(result)}",
      "app.get('/pricing/instruments',handler('page'))",
      "app.get('/pricing/stream',handler('live'))",
    ].join('\n'),
    'src/coinbase.ts': 'export function readCoinbasePortfolio(){}',
    'src/schedule.ts': '// weekly Monday schedule',
  })
  const api = (
    await searchProjects('Which /pricing/* endpoints exist?', [project], signal, 'specialist')
  ).api![0]!
  assert.deepEqual(
    api.routes.map((item) => item.returns),
    ['{ items, total }', 'Server-sent events'],
  )
  const other = await searchProjects(
    'Check Coinbase portfolio. Due Monday.',
    [project],
    signal,
    'specialist',
  )
  assert.equal(other.hits[0]?.path, 'src/coinbase.ts')
  assert.doesNotMatch(JSON.stringify(other), /weekly|monday/)
})
