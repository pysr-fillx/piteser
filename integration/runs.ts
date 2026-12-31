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
import { Pairing, cookieName } from '../apps/web/server/pairing.ts'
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
assert.deepEqual(Object.keys(input).sort(), ['agentId','baseCommit','runId','task','workId','workVersion'])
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
  process.stdout.write(JSON.stringify({summary:'private-output', command:'unexpected'}))
} else {
  process.stdout.write(JSON.stringify({summary:'Reviewed by ' + input.agentId}))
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
    { command: 'echo' },
  ])
    assert.equal((await send({ ...cmd, ...invalid })).status, 400)
  for (const invalid of [
    { commandId: create.commandId },
    { version: 2 },
    { decisionId: cmd.decisionId + 1 },
    { expectedBase: '0'.repeat(40) },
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
  assert.deepEqual(persisted, { enabled: false, baseCommit: null, items: [result] })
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
  assert.equal((await send(start('invalid'))).status, 200)
  const result = await wait(1, 'failed')
  assert.ok(result.worktree)
  assert.doesNotMatch(JSON.stringify(result), /private-output|private-provider-error/)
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

test('host configuration rejects unsafe paths, ambiguous mappings and unpinned bases', (t) => {
  const { file, config, env, directory } = fixture(t)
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
