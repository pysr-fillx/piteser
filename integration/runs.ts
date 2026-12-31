import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { WorkAgentId } from '@piteser/core/participation'
import type { WorkRun } from '@piteser/core/runs'
import { EventStore } from '../apps/bot/src/store.ts'
import { messagesApi } from '../apps/web/server/app.ts'
import { transactJournal } from '../apps/web/server/local.ts'
import { workServices } from '../apps/web/server/listen.ts'
import { Pairing, cookieName } from '../apps/web/server/pairing.ts'
import { publishSettings, type GitHubRequest } from '../apps/web/server/run-publication.ts'
import { runWorker } from '../apps/web/server/runs.ts'
import { workDetail } from '../apps/web/work-contract.ts'

const site = 'https://paired.example.test'
const models = { defaultModel: 'gpt-6-luna' }
const deadline = { timeout: 15_000 }
const target = () => ({ commandId: randomUUID(), id: 1, version: 1 })
const cancel = (runId: number) => ({ ...target(), action: 'cancel' as const, runId })
const definition = {
  title: 'Review checkout',
  objective: 'Improve the cart',
  priority: 'normal' as const,
  acceptanceCriteria: ['Review results'],
  project: 'Acme/Shop #17',
  owner: 'private-owner',
}

// The synthetic checkout and fixture runner require no provider or host Git settings.
const executable = `#!${process.execPath}
const fs = require('node:fs')
const assert = require('node:assert/strict')
const git = (...args) => require('node:child_process').execFileSync('/usr/bin/git',args,{encoding:'utf8'}).trim()
const input = JSON.parse(fs.readFileSync(0, 'utf8'))
assert.deepEqual(Object.keys(input).sort(), ['agentId','baseCommit','model','reasoningEffort','runId','task','workId','workVersion'])
assert.equal(input.reasoningEffort,'xhigh')
assert.equal(input.model,input.task==='configured'?'next-model':'gpt-6.3-astra')
assert.equal(process.argv.length, 2)
assert.equal(process.env.PITESER_WORK_RUNS_FILE, undefined)
assert.equal(process.env.USER, undefined)
assert.equal(process.env.PATH, '/usr/bin:/bin')
assert.equal(fs.readdirSync(process.env.HOME).length, 0)
assert.equal(git('rev-parse','HEAD'), input.baseCommit)
assert.equal(git('branch','--show-current'), '')
assert.equal(git('remote'), '')
assert.equal(fs.readFileSync('cart.txt','utf8'), 'pinned')
assert.ok(fs.statSync('.git').isFile())
fs.writeFileSync('cart.txt', input.task)
fs.writeFileSync('output.txt', input.agentId)
if (input.task === 'wait') {
  fs.writeFileSync('pid', String(process.pid))
  setInterval(() => {}, 1000)
} else if (input.task === 'invalid') {
  process.stderr.write('private-provider-error')
  process.stdout.write(JSON.stringify({model:input.model,summary:'private-output', command:'unexpected'}))
} else if (input.task === 'substitution') {
  process.stdout.write(JSON.stringify({model:'gpt-6-luna',summary:'private-output'}))
} else if (input.task === 'unverified') {
  process.stdout.write(JSON.stringify({summary:'private-output'}))
} else {
  process.stdout.write(JSON.stringify({model:input.model,summary:'Reviewed by ' + input.agentId}))
}
`

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'piteser-runs-'))
  const repository = join(directory, 'source repo')
  const runner = join(directory, 'test-runner')
  const file = join(directory, 'runs.json')
  const env = { PITESER_WORK_RUNS_FILE: file }
  mkdirSync(repository, { mode: 0o700 })
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', args, {
      cwd: repository,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: directory,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
      },
      encoding: 'utf8',
    }).trim()
  git('init', '--quiet', '--template=')
  chmodSync(join(repository, '.git'), 0o700)
  writeFileSync(join(repository, 'cart.txt'), 'pinned')
  git('add', 'cart.txt')
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    'commit',
    '--quiet',
    '-m',
    'Fixture',
  )
  const base = git('rev-parse', 'HEAD')
  writeFileSync(join(repository, 'cart.txt'), 'uncommitted')
  git('remote', 'add', 'origin', 'https://private.example.test/source')
  writeFileSync(runner, executable, { mode: 0o700 })
  const config = { project: 'acme/shop', repository, runner, base }
  writeFileSync(file, JSON.stringify([config]), { mode: 0o600 })
  const store = new EventStore(directory)
  const pairing = new Pairing({ origin: site, file: join(directory, 'pair.sqlite') })
  const runs = runWorker(directory, env, models)
  t.after(() => {
    runs.stop()
    store.close()
    pairing.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const create = {
    action: 'create' as const,
    definition,
    commandId: randomUUID(),
    request: 'private-request',
  }
  store.saveWork(create, models)
  const decisions = new Map<WorkAgentId, number>()
  for (const id of ['engineer', 'design', 'qa', 'investigator'] as const) {
    const job = store.claimDecision(id)!
    decisions.set(id, job.id)
    assert.ok(
      store.finishDecision(job, {
        action: id === 'investigator' ? 'watch' : 'join',
        reason: 'Test scope.',
      }),
    )
  }
  const start = (task: string, agentId: WorkAgentId = 'engineer') => ({
    ...target(),
    action: 'start' as const,
    task,
    agentId,
    decisionId: decisions.get(agentId)!,
    expectedBase: base,
    expectedModel: 'gpt-6.3-astra',
  })
  const reviews = { models, runs, refresh: () => {} }
  const api = messagesApi(directory, null, undefined, undefined, pairing, undefined, reviews)
  const headers = {
    origin: site,
    'x-piteser': 'messages',
    'content-type': 'application/json',
    'x-forwarded-proto': 'https',
    cookie: cookieName + '=' + pairing.pair(pairing.issue()),
  }
  const send = (body: unknown, extra = {}, path = 'runs') =>
    api.request(site + '/api/' + path, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    })
  const detail = async () =>
    workDetail.parse(await (await api.request(site + '/api/work/1', { headers })).json())
  const wait = (id: number, status: WorkRun['status']) =>
    t.waitFor(async () => {
      const run = (await detail()).runs.items.find((r) => r.id === id)
      assert.equal(run?.status, status)
      return run!
    }, deadline)
  const checkout = (run: WorkRun) => join(directory, 'runs', run.worktree!)
  return {
    start,
    directory,
    file,
    env,
    git,
    config,
    store,
    runs,
    reviews,
    headers,
    send,
    detail,
    wait,
    checkout,
    create,
  }
}

test('only a paired owner can approve a concrete task for a current joined agent and configured project', async (t) => {
  const { start, directory, reviews, headers, send, detail, create, store } = fixture(t)
  const cmd = start('Check the cart')
  assert.ok((await detail()).runs.enabled)
  assert.equal((await detail()).runs.baseCommit, cmd.expectedBase)
  assert.equal((await detail()).runs.model, 'gpt-6.3-astra')
  assert.ok((await detail()).agents.every((a) => a.model === 'gpt-6-luna'))
  assert.equal((await send(cmd, { cookie: '' })).status, 401)
  assert.equal((await send(cmd, { origin: 'https://other.example.test' })).status, 403)
  const local = messagesApi(directory, null, undefined, undefined, undefined, undefined, reviews)
  assert.equal(
    (
      await local.request('http://localhost/api/runs', {
        method: 'POST',
        headers: { ...headers, origin: 'http://localhost' },
        body: JSON.stringify(cmd),
      })
    ).status,
    403,
  )
  for (const invalid of [
    { runner: '/bin/sh' },
    { repository: directory },
    { task: '  ' },
    { task: 'invalid\0task' },
    { task: 'a'.repeat(4001) },
    { base: 'HEAD' },
    { model: 'gpt-6-luna' },
    { reasoningEffort: 'low' },
    { command: 'echo' },
  ])
    assert.equal((await send({ ...cmd, ...invalid })).status, 400)
  for (const invalid of [
    { commandId: create.commandId },
    { version: 2 },
    { decisionId: cmd.decisionId + 1 },
    { expectedBase: '0'.repeat(40) },
    { expectedModel: 'gpt-6-luna' },
    { agentId: 'investigator' },
    { agentId: 'mobile' },
  ])
    assert.equal((await send({ ...cmd, ...invalid })).status, 409)
  const off = runWorker(directory, {}, models)
  assert.throws(() => off.save(cmd), /unavailable/)
  store.saveWork(
    { ...create, commandId: randomUUID(), definition: { ...definition, project: 'other/shop' } },
    models,
  )
  assert.equal((await send({ ...cmd, id: 2 })).status, 409)
  assert.deepEqual((await detail()).runs.items, [])
  assert.equal(existsSync(join(directory, 'runs')), false)
})

test('one approval creates one private detached worktree, leaves the source alone and persists review results', async (t) => {
  const { start, directory, config, git, send, wait, checkout, store, detail, runs } = fixture(t)
  const cmd = start('Review the cart. Keep "$PATH" literal.')
  assert.deepEqual(await (await send(cmd)).json(), { id: 1 })
  assert.equal((await send(cmd)).status, 200)
  assert.equal((await send({ ...cmd, task: 'Different task' })).status, 409)
  assert.throws(
    () => store.saveWork({ ...target(), commandId: cmd.commandId, action: 'edit', definition }),
    /already used/,
  )
  const result = await wait(1, 'succeeded')
  assert.equal(result.baseCommit, config.base)
  assert.equal(result.model, 'gpt-6.3-astra')
  assert.ok(result.startedAt && result.finishedAt)
  assert.equal(result.summary, 'Reviewed by engineer')
  assert.deepEqual(result.files, ['cart.txt', 'output.txt'])
  assert.equal(readFileSync(join(checkout(result), 'cart.txt'), 'utf8'), cmd.task)
  assert.equal(readFileSync(join(config.repository, 'cart.txt'), 'utf8'), 'uncommitted')
  assert.equal(git('status', '--porcelain'), 'M cart.txt')
  assert.equal(git('worktree', 'list', '--porcelain').match(/^worktree /gm)?.length, 1)
  assert.equal((await send(cmd)).status, 200)
  assert.equal(readdirSync(join(directory, 'runs')).length, 1)
  assert.equal((await detail()).item.version, 1)
  assert.doesNotMatch(
    JSON.stringify((await detail()).runs),
    /private-owner|private-request|test-runner|source repo|private\.example/,
  )
  runs.stop()
  const restarted = runWorker(directory, {}, models)
  restarted.refresh()
  const { item } = await detail()
  const persisted = transactJournal(directory, (db) => restarted.detail(db, item))
  assert.deepEqual(persisted, {
    enabled: false,
    automatic: false,
    destination: null,
    baseCommit: null,
    model: null,
    items: [result],
  })
})

test('changing the host Run model invalidates stale approval and leaves earlier execution history intact', async (t) => {
  const { start, runs, wait, directory, env, detail } = fixture(t)
  const before = await detail()
  runs.save(start('first'))
  await wait(1, 'succeeded')
  runs.stop()
  const next = runWorker(directory, { ...env, PITESER_WORK_RUN_MODEL: 'next-model' }, models)
  t.after(next.stop)
  const read = () => transactJournal(directory, (db) => next.detail(db, before.item))
  assert.equal(read().model, 'next-model')
  assert.throws(() => next.save(start('configured')), /Run model changed/)
  next.save({ ...start('configured'), expectedModel: 'next-model' })
  assert.equal((await wait(2, 'succeeded')).model, 'next-model')
  assert.equal(read().items[1]?.model, 'gpt-6.3-astra')
  assert.deepEqual((await detail()).agents, before.agents)
  // Reproduce an older journal, including a read before the first new approval.
  transactJournal(directory, (db) =>
    db.exec(
      'DROP INDEX automatic_active; ALTER TABLE work_runs DROP COLUMN model; ALTER TABLE work_runs DROP COLUMN checks',
    ),
  )
  assert.equal(read().items[0]?.model, null)
  assert.equal(read().items[0]?.checks, null)
  next.save({ ...start('configured'), expectedModel: 'next-model' })
  assert.equal((await wait(3, 'succeeded')).model, 'next-model')
  assert.equal(read().items[1]?.model, null)
})

test('parallel Runs are isolated, queued work is cancellable and revoked joins stop the running process', async (t) => {
  const { start, send, detail, wait, checkout } = fixture(t)
  for (const role of ['engineer', 'design', 'qa'] as const)
    assert.equal((await send(start('wait', role))).status, 200)
  assert.equal((await send(start('repeat'))).status, 409)
  const pids = await t.waitFor(async () => {
    const items = (await detail()).runs.items
    assert.equal(items.filter((r) => r.status === 'running').length, 2)
    return [1, 2].map((id) =>
      Number(readFileSync(join(checkout(items.find((r) => r.id === id)!), 'pid'), 'utf8')),
    )
  }, deadline)
  assert.notEqual(pids[0], pids[1])
  const retained = (await detail()).runs.items.filter((r) => r.worktree).map(checkout)
  assert.equal(new Set(retained).size, 2)
  assert.equal((await wait(3, 'queued')).worktree, null)
  for (const id of [3, 1]) {
    const cmd = cancel(id)
    assert.equal((await send(cmd)).status, 200)
    assert.equal((await send(cmd)).status, 200)
    await wait(id, 'cancelled')
  }
  const latest = (await detail()).agents.find((a) => a.id === 'design')!.history[0]!.id
  assert.equal(
    (await send({ ...target(), action: 'pause', agentId: 'design', latest }, {}, 'participation'))
      .status,
    200,
  )
  await wait(2, 'cancelled')
  assert.equal((await send(start('retry', 'design'))).status, 409)
  await t.waitFor(() => {
    for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  }, deadline)
  for (const path of retained) assert.ok(existsSync(join(path, 'output.txt')))
})

test('a newer revision revokes approval before launch and stale memberships cannot authorize the next Run', async (t) => {
  const { start, directory, store, runs, wait, send } = fixture(t)
  const cmd = start('wait')
  runs.save(cmd)
  store.saveWork({ ...target(), action: 'edit', definition }, models)
  runs.refresh()
  assert.equal((await wait(1, 'cancelled')).worktree, null)
  await t.waitFor(() => assert.deepEqual(readdirSync(join(directory, 'runs')), []), deadline)
  assert.equal((await send(cmd)).status, 200)
  assert.equal((await send(start('retry'))).status, 409)
  assert.equal((await send({ ...start('retry'), version: 2 })).status, 409)
  store.finishDecision(store.claimDecision('engineer')!)
  assert.equal((await send({ ...start('retry'), version: 2 })).status, 409)
  store.saveWork(
    {
      ...target(),
      version: 2,
      action: 'transition',
      state: { status: 'cancelled', reason: 'Closed' },
    },
    models,
  )
  assert.equal((await send({ ...start('retry'), version: 3 })).status, 409)
})

test('invalid runner responses leave the worktree but hide raw process output', async (t) => {
  const { start, send, wait } = fixture(t)
  for (const [i, task] of ['invalid', 'substitution', 'unverified'].entries()) {
    assert.equal((await send(start(task))).status, 200)
    const result = await wait(i + 1, 'failed')
    assert.ok(result.worktree)
    assert.doesNotMatch(JSON.stringify(result), /private-output|private-provider-error/)
  }
})

test('abrupt listener death stops the runner and never replays approval on restart', async (t) => {
  const { start, runs, wait, directory, env, checkout, detail } = fixture(t)
  const cmd = start('wait')
  const worker = new URL('../apps/web/server/runs.ts', import.meta.url).href
  const script = join(directory, 'fixture-host.mjs')
  writeFileSync(
    script,
    `import { runWorker } from ${JSON.stringify(worker)}
    runWorker(process.cwd(), ${JSON.stringify(env)}, ${JSON.stringify(models)}).save(${JSON.stringify(cmd)})`,
  )
  const host = spawn(process.execPath, [script], {
    cwd: directory,
    env: { PATH: '/usr/bin:/bin', HOME: directory },
    stdio: 'ignore',
  })
  const exited = once(host, 'exit')
  try {
    const pid = await t.waitFor(async () => {
      const run = (await detail()).runs.items[0]!
      return Number(readFileSync(join(checkout(run), 'pid'), 'utf8'))
    }, deadline)
    host.kill('SIGKILL')
    await exited
    await t.waitFor(() => assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }), deadline)
  } finally {
    if (host.exitCode === null && !host.signalCode) host.kill('SIGKILL')
  }
  assert.equal((await detail()).runs.items[0]?.status, 'running')
  runs.refresh()
  assert.match((await wait(1, 'failed')).summary!, /host stopped/)
  assert.equal(runs.save(cmd), 1)
  assert.equal(readdirSync(join(directory, 'runs')).length, 1)
})

test('the host can pin separate commits for Work revisions in one project', async (t) => {
  const { file, config, env, directory, store, detail } = fixture(t)
  const work = { id: 1, version: 1 }
  const scoped = { ...config, work, base: 'b'.repeat(40) }
  const load = () => runWorker(directory, env, models)
  writeFileSync(
    file,
    JSON.stringify([config, scoped, { ...scoped, work: { ...work, id: 2 }, base: 'a'.repeat(40) }]),
  )
  const worker = load()
  const current = async () => {
    const { item } = await detail()
    return transactJournal(directory, (db) => worker.detail(db, item))
  }
  assert.equal((await current()).baseCommit, scoped.base)
  store.saveWork({ ...target(), action: 'edit', definition }, models)
  assert.equal((await current()).baseCommit, config.base)
  writeFileSync(file, JSON.stringify([scoped, scoped]))
  assert.throws(load, /private Work Runs/)
})

test('host configuration rejects invalid models, unsafe paths, ambiguous mappings and unpinned bases', (t) => {
  const { file, config, env, directory } = fixture(t)
  for (const invalid of ['model with spaces', 'a'.repeat(121)]) {
    assert.throws(
      () => runWorker(directory, { ...env, PITESER_WORK_RUN_MODEL: invalid }, models),
      /Work Run model ID/,
    )
  }
  const load = () => runWorker(directory, env, models)
  const link = join(directory, 'runner-link')
  symlinkSync(config.runner, link)
  const inside = join(config.repository, 'runner')
  writeFileSync(inside, executable, { mode: 0o700 })
  for (const invalid of [
    [{ ...config, runner: './runner' }],
    [{ ...config, repository: 'relative' }],
    [{ ...config, runner: link }],
    [{ ...config, runner: inside }],
    [{ ...config, automation: { verifier: inside } }],
    [{ ...config, automation: { verifier: link } }],
    [{ ...config, automation: { verifier: config.runner } }],
    [{ ...config, automation: { verifier: './verify' } }],
    [{ ...config, base: 'main' }],
    [config, { ...config, project: 'ACME/shop #1' }],
  ]) {
    writeFileSync(file, JSON.stringify(invalid))
    assert.throws(load, /private Work Runs/)
  }
  writeFileSync(file, JSON.stringify([config]))
  chmodSync(file, 0o644)
  assert.throws(load, /private Work Runs/)
})

// Use real disposable Git worktrees and independent host processes for the
// execution and verification boundary. Neither process can select the other.
function automaticFixture(
  t: TestContext,
  mode: 'fix' | 'blocked' | 'incomplete' | 'hang' | 'interrupt',
) {
  const f = fixture(t)
  f.runs.stop()
  const verifier = join(f.directory, 'verifier')
  const read = `#!${process.execPath}
const fs=require('node:fs')
const assert=require('node:assert/strict')
const input=JSON.parse(fs.readFileSync(0,'utf8'))
const {attempt,feedback,objective,acceptanceCriteria,notes}=input.automation
const mode=${JSON.stringify(mode)}
assert.equal(input.model,'gpt-6.3-astra')
assert.equal(input.reasoningEffort,'xhigh')
assert.equal(input.agentId,'engineer')
assert.equal(objective,'Improve the cart')
assert.deepEqual(acceptanceCriteria,['Review results'])
assert.doesNotMatch(JSON.stringify(input),/private-owner|private-request/)
`
  writeFileSync(
    f.config.runner,
    read +
      `
if (mode==='fix') {
  assert.deepEqual(notes,['engineer · Check rounding.'])
  if(attempt===2) {
    assert.equal(feedback,'Check decimal rounding.')
    assert.equal(fs.readFileSync('cart.txt','utf8'),'first edit')
  }
}
fs.writeFileSync('cart.txt',attempt===1?'first edit':'corrected')
console.log(JSON.stringify({model:input.model,summary:'Updated cart.'}))
`,
  )
  writeFileSync(
    verifier,
    read +
      `
const result=fs.readFileSync('cart.txt','utf8')
if(mode==='hang'|| (mode==='interrupt' && attempt===1)){
  fs.writeFileSync('verifying','in progress')
  setInterval(()=>{},1000)
} else if(mode==='blocked') console.log(JSON.stringify({status:'blocked',feedback:'Missing a required dependency.'}))
else if(mode==='incomplete') console.log(JSON.stringify({status:'passed',evidence:['One','Extra']}))
else if(result==='first edit') console.log(JSON.stringify({status:'retry',feedback:'Check decimal rounding.'}))
else console.log(JSON.stringify({status:'passed',evidence:['Rounding test passed.']}))
`,
    { mode: 0o700 },
  )
  writeFileSync(f.file, JSON.stringify([{ ...f.config, automation: { verifier } }]))
  function attach(runs = runWorker(f.directory, f.env, models)) {
    f.reviews.runs = runs
    t.after(runs.stop)
    return runs
  }
  const verifying = () =>
    t.waitFor(async () => {
      const run = (await f.detail()).runs.items[0]!
      assert.ok(run?.worktree && existsSync(join(f.checkout(run), 'verifying')))
      return run
    }, deadline)
  return { ...f, attach, verifying }
}

test('a Luna join and settled discussion automatically trigger one Astra Run, fix and verified Work completion', async (t) => {
  const { directory, env, store, attach, detail, wait, git, checkout, start, send } =
    automaticFixture(t, 'fix')
  const discussion = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const service = workServices(
    directory,
    {
      ...env,
      PITESER_WORK_AGENT_MODEL: 'gpt-6-luna',
      PITESER_WORK_AGENT_URL: 'https://models.example.test/v1/chat/completions',
      PITESER_WORK_DISCUSSION: 'on',
    },
    async (_url, init) => {
      assert.ok(typeof init?.body === 'string')
      const body = JSON.parse(init.body)
      assert.equal(body.model, 'gpt-6-luna')
      assert.equal(body.reasoning_effort, undefined)
      const context = JSON.parse(body.messages[1].content)
      if (context.joined) {
        discussion.resolve()
        await release.promise
      }
      const answer = context.joined
        ? { action: 'post', kind: 'proposal', text: 'Check rounding.', mentions: [], replyTo: null }
        : {
            action: body.messages[0].content.includes('Software engineer') ? 'join' : 'watch',
            reason: 'Check implementation.',
          }
      return Response.json({
        model: body.model,
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content: JSON.stringify(answer) },
          },
        ],
      })
    },
  )
  t.after(service.stop)
  attach(service.runs)
  store.saveWork({ ...target(), action: 'edit', definition }, service.models, true)
  service.start()
  await discussion.promise
  assert.equal((await detail()).runs.automatic, true)
  assert.equal((await detail()).runs.items.length, 0)
  assert.equal((await send({ ...start('bypass'), version: 2 })).status, 409)
  release.resolve()
  const run = await wait(1, 'succeeded')
  assert.deepEqual(run.checks, [
    { status: 'retry', feedback: 'Check decimal rounding.' },
    { status: 'passed', evidence: ['Rounding test passed.'] },
  ])
  assert.equal(readFileSync(join(checkout(run), 'cart.txt'), 'utf8'), 'corrected')
  assert.equal(git('status', '--porcelain'), 'M cart.txt')
  assert.deepEqual(run.files, ['cart.txt'])
  service.runs.refresh()
  const result = await detail()
  assert.equal(result.runs.items.length, 1)
  assert.equal(result.item.version, 3)
  assert.deepEqual(result.item.state, {
    status: 'completed',
    summary: 'Updated cart.',
    evidence: 'Run #1\n1. Rounding test passed.',
  })
  assert.match(result.history[0]!.note, /Run #1/)
  assert.ok(result.agents.every((a) => a.participation === null))
  assert.equal(result.requests[0]!.status, 'accepted')
})

for (const mode of ['incomplete', 'blocked'] as const) {
  test(
    'automatic Runs pause on ' + mode + ' verification and never loop across a restart',
    async (t) => {
      const { attach, wait, detail, directory } = automaticFixture(t, mode)
      if (mode === 'blocked') {
        // Existing joins can come from a journal created before discussion support.
        transactJournal(directory, (db) =>
          db.exec(`
          DROP TRIGGER decline_discussion;
          DROP TABLE discussion_turns;
          DROP TABLE discussion_messages;
          DROP TABLE discussion_commands;
        `),
        )
      }
      const runs = attach()
      runs.refresh()
      const run = await wait(1, 'failed')
      assert.equal(run.checks?.length, mode === 'blocked' ? 1 : 3)
      assert.match(run.summary!, mode === 'blocked' ? /dependency/ : /criterion/)
      runs.stop()
      attach().refresh()
      const result = await detail()
      assert.equal(result.runs.items.length, 1)
      assert.equal(result.item.state.status, 'waiting')
      assert.equal(result.item.version, 2)
      assert.equal(result.history[0]?.evidence, null)
    },
  )
}

test('automatic cancellation while verifying is durable even with other joined agents', async (t) => {
  const { attach, verifying, send, detail } = automaticFixture(t, 'hang')
  const runs = attach()
  runs.refresh()
  await verifying()
  assert.equal((await send(cancel(1))).status, 200)
  runs.stop()
  attach().refresh()
  const result = await detail()
  assert.equal(result.runs.items.length, 1)
  assert.equal(result.runs.items[0]?.status, 'cancelled')
  assert.equal(result.item.state.status, 'open')
})

test('newer Work invalidates an automatic check, and a watch or pass never starts its replacement', async (t) => {
  const { attach, verifying, store, detail, wait } = automaticFixture(t, 'hang')
  const runs = attach()
  runs.refresh()
  await verifying()
  store.saveWork(
    { ...target(), action: 'edit', definition: { ...definition, title: 'Different scope' } },
    models,
  )
  for (const role of ['engineer', 'design', 'qa', 'investigator'] as const) {
    const job = store.claimDecision(role)!
    store.finishDecision(job, {
      action: role === 'qa' ? 'watch' : 'pass',
      reason: 'Outside my scope.',
    })
  }
  runs.refresh()
  await wait(1, 'cancelled')
  runs.stop()
  attach().refresh()
  const result = await detail()
  assert.equal(result.item.version, 2)
  assert.equal(result.item.state.status, 'open')
  assert.equal(result.runs.items.length, 1)
})

test('an interrupted automatic Run resumes with a bounded attempt in a fresh checkout', async (t) => {
  const { attach, verifying, wait, detail } = automaticFixture(t, 'interrupt')
  const runs = attach()
  runs.refresh()
  const first = await verifying()
  runs.stop()
  attach().refresh()
  const next = await wait(2, 'succeeded')
  assert.notEqual(first.worktree, next.worktree)
  assert.equal(next.checks?.length, 2)
  assert.equal((await detail()).item.state.status, 'completed')
})

const publication = {
  repository: 'acme/shop',
  baseBranch: 'main',
  paths: ['cart.txt'],
  title: 'Fix the cart',
  body: 'Verified the rounding example.',
}

test('publication requires explicit repository files and a plain destination', () => {
  assert.ok(publishSettings.safeParse(publication).success)
  for (const paths of [
    [],
    ['../cart.txt'],
    ['/tmp/config'],
    ['src/.env'],
    ['.github/workflows/test.yml'],
    ['piteser-review-1-2.md'],
    ['*'],
    ['cart.txt', 'cart.txt'],
  ])
    assert.equal(publishSettings.safeParse({ ...publication, paths }).success, false)
  for (const fields of [
    { repository: 'acme/shop?field=x' },
    { baseBranch: '../main' },
    { branch: 'main' },
    { force: true },
  ])
    assert.equal(publishSettings.safeParse({ ...publication, ...fields }).success, false)
})

function publicationFixture(t: TestContext) {
  const f = automaticFixture(t, 'blocked')
  const verifier = join(f.directory, 'verifier')
  const configure = (pullRequest = publication) =>
    writeFileSync(f.file, JSON.stringify([{ ...f.config, automation: { verifier, pullRequest } }]))
  configure()
  const check = (code = '') =>
    writeFileSync(
      verifier,
      `#!${process.execPath}
const fs=require('node:fs')
const {automation}=JSON.parse(fs.readFileSync(0,'utf8'))
${code}
console.log(JSON.stringify({status:'passed',evidence:['Cart check passed.']}))
`,
    )
  check()
  const branch = 'piteser/work-1-v1'
  const commit = 'c'.repeat(40)
  const state = {
    base: f.config.base,
    branch: '',
    pull: false,
    loseResponse: false,
    pause: false,
  }
  const writes: { route: string; body: unknown }[] = []
  const ref = (name: string, sha: string) => ({
    ref: 'refs/heads/' + name,
    object: { type: 'commit', sha },
  })
  const side = (ref: string, sha: string) => ({
    ref,
    sha,
    repo: { full_name: publication.repository },
  })
  const pr = () => ({
    state: 'open',
    number: 42,
    head: side(branch, state.branch),
    base: side('main', state.base),
  })
  const request: GitHubRequest = async (endpoint, body, signal) => {
    assert.ok(!signal.aborted)
    assert.ok(endpoint.startsWith('repos/acme/shop/'))
    const route = endpoint.slice('repos/acme/shop'.length)
    if (body !== undefined) writes.push({ route, body })
    if (route === '/git/ref/heads/main') return ref('main', state.base)
    if (route === '/git/commits/' + f.config.base)
      return { tree: { sha: f.git('rev-parse', 'HEAD^{tree}') } }
    if (route === '/git/trees') return { sha: 'b'.repeat(40) }
    if (route === '/git/commits') return { sha: commit }
    if (route === '/pulls?state=all&head=' + encodeURIComponent('acme:' + branch))
      return state.pull ? [pr()] : []
    if (route === '/git/matching-refs/heads/' + branch)
      return state.branch ? [ref(branch, state.branch)] : []
    if (route === '/git/ref/heads/' + branch) return ref(branch, state.branch)
    if (route === '/git/refs') {
      state.branch = commit
      return ref(branch, commit)
    }
    if (route === '/pulls') {
      state.pull = true
      if (state.pause)
        await new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }),
        )
      if (state.loseResponse) throw new Error('disconnected')
      return pr()
    }
    throw new Error('Unexpected route')
  }
  function start() {
    const worker = f.attach(runWorker(f.directory, f.env, models, request))
    worker.refresh()
    return worker
  }
  return { ...f, check, configure, state, writes, branch, commit, start }
}

test('only the verified change reaches a new draft PR and a lost response reconciles to one delivery', async (t) => {
  const f = publicationFixture(t)
  f.state.loseResponse = true
  f.start()
  assert.deepEqual((await f.detail()).runs.destination, {
    repository: 'acme/shop',
    baseBranch: 'main',
  })
  const run = await f.wait(1, 'succeeded')
  assert.deepEqual(run.pullRequest, {
    repository: 'acme/shop',
    baseBranch: 'main',
    branch: f.branch,
    commit: f.commit,
    number: 42,
  })
  const label = 'Piteser Work W-1 · revision 1 · Run 1'
  assert.deepEqual(f.writes, [
    {
      route: '/git/trees',
      body: {
        base_tree: f.git('rev-parse', 'HEAD^{tree}'),
        tree: [{ path: 'cart.txt', type: 'blob', mode: '100644', content: 'first edit' }],
      },
    },
    {
      route: '/git/commits',
      body: {
        message: publication.title + '\n\n' + label,
        tree: 'b'.repeat(40),
        parents: [f.config.base],
      },
    },
    { route: '/git/refs', body: { ref: 'refs/heads/' + f.branch, sha: f.commit } },
    {
      route: '/pulls',
      body: {
        base: 'main',
        head: f.branch,
        draft: true,
        title: publication.title,
        body: publication.body + '\n\n' + label,
      },
    },
  ])
  const result = await f.detail()
  assert.deepEqual(result.item.state, {
    status: 'completed',
    summary: 'Draft PR https://github.com/acme/shop/pull/42\nUpdated cart.',
    evidence: 'Run #1\n1. Cart check passed.',
  })
  assert.equal(f.git('status', '--porcelain'), 'M cart.txt')
})

for (const mode of [
  'moved base',
  'foreign branch',
  'no edits',
  'unapproved file',
  'verification mutation',
  'blocked',
] as const) {
  test('publication pauses on ' + mode, async (t) => {
    const f = publicationFixture(t)
    if (mode === 'moved base') f.state.base = 'a'.repeat(40)
    if (mode === 'foreign branch') f.state.branch = 'a'.repeat(40)
    if (mode === 'no edits' || mode === 'unapproved file')
      writeFileSync(
        f.config.runner,
        `#!${process.execPath}
const input=JSON.parse(require('node:fs').readFileSync(0,'utf8'))
${mode === 'unapproved file' ? "require('node:fs').writeFileSync('other.txt','private')" : ''}
console.log(JSON.stringify({model:input.model,summary:'Done.'}))`,
      )
    if (mode === 'verification mutation')
      f.check("fs.writeFileSync('cart.txt','changed during verification')")
    if (mode === 'blocked')
      f.check(
        "console.log(JSON.stringify({status:'blocked',feedback:'Failed test.'}));process.exit(0)",
      )
    f.start()
    const run = await f.wait(1, 'failed')
    assert.deepEqual(
      f.writes.map((w) => w.route),
      mode === 'foreign branch' ? ['/git/trees', '/git/commits'] : [],
    )
    assert.ok(!run.pullRequest?.number)
    assert.equal((await f.detail()).item.state.status, 'waiting')
    if (mode === 'foreign branch') assert.equal(f.state.branch, 'a'.repeat(40))
    if (mode === 'verification mutation') assert.match(run.summary!, /changed during verification/)
  })
}

for (const mode of ['resume', 'new policy', 'cancel'] as const) {
  test('publication in flight when the host receives ' + mode, async (t) => {
    const f = publicationFixture(t)
    f.state.pause = true
    const worker = f.start()
    await t.waitFor(() => assert.ok(f.state.pull), deadline)
    const running = (await f.detail()).runs.items[0]!
    assert.equal(running.pullRequest?.commit, f.commit)
    assert.equal(running.pullRequest?.number, null)
    if (mode === 'cancel') assert.equal((await f.send(cancel(1))).status, 200)
    worker.stop()
    if (mode === 'new policy') f.configure({ ...publication, repository: 'acme/other' })
    f.state.pause = false
    f.start()
    const result = await f.wait(1, mode === 'resume' ? 'succeeded' : 'cancelled')
    assert.equal(result.worktree, running.worktree)
    assert.equal(result.pullRequest?.number, mode === 'resume' ? 42 : null)
    assert.equal((await f.detail()).item.state.status, mode === 'resume' ? 'completed' : 'open')
    assert.deepEqual(
      f.writes.map((w) => w.route),
      ['/git/trees', '/git/commits', '/git/refs', '/pulls'],
    )
  })
}
