import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { Store } from '@piteser/agent'
import { announceRelease } from '@piteser/agent/announcements'
import { verifiedRelease, type ReadGitHub } from '@piteser/agent/releases'
import type { ReleaseProject } from '@piteser/core/releases'
import { connectX, openXStore, WrongAccountError, xTarget } from '@piteser/x'
import { monitorReleases, writer, type WritingModels } from '../apps/bot/src/announcements/host.ts'
import { models, text } from './fixtures/copy.ts'
import { fixture, other, published, sha } from './fixtures/releases.ts'

const signal = new AbortController().signal
async function checkProject(
  key: ReleaseProject,
  store: NonNullable<ReturnType<typeof openXStore>>,
  read: ReadGitHub,
  write: ReturnType<typeof writer>,
  stop: AbortSignal,
  transport: typeof fetch,
) {
  const target = xTarget(store, key, stop, transport)
  if (target)
    await announceRelease(
      target,
      (project, since, seen) => verifiedRelease(project, read, since, seen),
      write,
    )
}

const connection = {
  project: 'cashmine',
  id: '12345',
  username: 'CashMineio',
  clientId: 'test-client',
  refresh: 'fixture-refresh',
} as const
function storage(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'piteser-x-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const open = () => {
    const store = openXStore(dir, true)!
    t.after(() => store.close())
    return store
  }
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(published) - 1000 })
  const store = open()
  return { dir, store, open }
}

function xApi(
  deliver: () => Response = () => Response.json({ data: { id: '1001' } }, { status: 201 }),
) {
  const requests: Request[] = []
  const identity: { id: string; username: string } = {
    id: connection.id,
    username: connection.username,
  }
  const transport: typeof fetch = async (input, init) => {
    const req = new Request(input, init)
    requests.push(req)
    const path = new URL(req.url).pathname
    if (path === '/2/oauth2/token')
      return Response.json({ access_token: 'fixture-access', refresh_token: 'rotated' })
    if (path === '/2/users/me') return Response.json({ data: identity })
    if (path === '/2/tweets') return deliver()
    throw new Error('Unexpected request')
  }
  return { transport, requests, identity }
}

test('existing delivery claims remain reserved when upgrading to typed outcomes', (t) => {
  const { dir, open } = storage(t)
  const db = new DatabaseSync(join(dir, 'x-announcements.sqlite'))
  db.exec(`
    ALTER TABLE announcements DROP COLUMN postId;
    ALTER TABLE announcements DROP COLUMN http;
    ALTER TABLE announcements RENAME COLUMN status TO result;
  `)
  const results = [
    'https://x.com/i/status/1234',
    'rejected (HTTP 403)',
    'unknown',
    'skipped',
    'duplicate',
  ]
  for (const [i, result] of results.entries()) {
    db.prepare('INSERT INTO announcements VALUES (?, ?, ?, ?, NULL, ?, ?, ?)').run(
      'cashmine',
      10 + i,
      'v2026.12.29.' + i,
      String(i).repeat(40),
      'CashMineio',
      published,
      result,
    )
  }
  db.close()
  const upgraded = open()
  assert.deepEqual(
    upgraded
      .status()
      .receipts.map((row) => row.result)
      .reverse(),
    results,
  )
  assert.deepEqual(
    upgraded.receiptsAfter(0).map(({ receipt }) => receipt.status),
    ['posted', 'rejected', 'unknown', 'skipped', 'duplicate'],
  )
  assert.ok(open().seen('cashmine', 'other', sha, 12))
})

test('a checked release posts once across polls, races and restarts, using only the approved project account', async (t) => {
  const { open, store, dir } = storage(t)
  const f = fixture()
  const api = xApi()
  const { service, calls } = models()
  const poll = (db = store) =>
    checkProject('cashmine', db, f.read, writer(service, {}, signal), signal, api.transport)
  await poll()
  assert.equal(f.requests.length, 0)
  store.connect(connection)
  const second = open()
  await Promise.all([poll(), poll(second)])
  await poll(open())
  assert.equal(api.requests.filter((r) => r.url.endsWith('/tweets')).length, 1)
  assert.equal(store.account('cashmine')?.refresh, 'rotated')
  const post = api.requests.find((r) => r.url.endsWith('/tweets'))!
  assert.equal(post.method, 'POST')
  assert.equal(post.headers.get('authorization'), 'Bearer fixture-access')
  assert.equal(
    post.headers.get('idempotency-key'),
    createHash('sha256')
      .update('cashmine/' + sha)
      .digest('hex'),
  )
  assert.deepEqual(await post.json(), { text })
  for (const req of api.requests) {
    assert.equal(new URL(req.url).origin, 'https://api.x.com')
    assert.equal(req.redirect, 'error')
  }
  const params = new URLSearchParams(await api.requests[0]!.text())
  assert.deepEqual(Object.fromEntries(params), {
    client_id: 'test-client',
    grant_type: 'refresh_token',
    refresh_token: 'fixture-refresh',
  })
  assert.equal(statSync(join(dir, 'x-announcements.sqlite')).mode & 0o777, 0o600)
  assert.equal(store.status().receipts[0]?.result, 'https://x.com/i/status/1001')
  assert.doesNotMatch(
    JSON.stringify([store.status(), calls]),
    /fixture-refresh|rotated|fixture-access|test-client/,
  )
  store.disconnect('cashmine')
  store.connect(connection)
  await poll()
  assert.ok(store.seen('cashmine', 'another-tag', sha))
  assert.ok(store.seen('cashmine', f.tag, other))
  assert.ok(store.seen('cashmine', 'another-tag', other, f.release.id))
  assert.ok(!store.seen('fillx', f.tag, sha))
  const grant = store.account('cashmine')!
  assert.equal(store.claim(grant, { tag: 'v2026.12.29.3', sha: other, id: 456 }, text), false)
  assert.equal(store.status().receipts[0]?.result, 'duplicate')
})

test('X rejections, timeouts, malformed success and crashes do not replay or store response bodies', async (t) => {
  const { store, open } = storage(t)
  store.connect(connection)
  const cases: [() => Response, string][] = [
    [
      () => {
        throw new Error('private response')
      },
      'unknown',
    ],
    [() => new Response('private response', { status: 500 }), 'unknown'],
    [() => Response.json({ data: { text: 'private response' } }, { status: 201 }), 'unknown'],
    [() => new Response('private response', { status: 403 }), 'rejected (HTTP 403)'],
  ]
  for (const [i, [respond, expected]] of cases.entries()) {
    const f = fixture()
    const tag = 'v2026.12.29.' + (30 + i)
    const commit = String(i).repeat(40)
    for (const run of f.runs) {
      run.head_branch = tag
      run.head_sha = commit
    }
    for (const job of f.jobs) job.head_sha = commit
    f.release.tag_name = tag
    f.release.id = 500 + i
    f.ref.object.sha = commit
    const api = xApi(respond)
    const poll = () =>
      checkProject(
        'cashmine',
        open(),
        (path) => f.read(path.replace(tag, f.tag)),
        async () => text + i,
        signal,
        api.transport,
      )
    await poll()
    await poll()
    assert.equal(api.requests.length, 3)
    assert.equal(store.status().receipts[0]?.result, expected)
    assert.doesNotMatch(JSON.stringify(store.status()), /private response/)
  }
  const f = fixture()
  const grant = store.account('cashmine')!
  assert.ok(store.claim(grant, { id: 123, sha, tag: f.tag }, text))
  const api = xApi()
  await checkProject('cashmine', open(), f.read, async () => text, signal, api.transport)
  assert.equal(api.requests.length, 0)
  assert.equal(store.status().receipts[0]?.result, 'unknown')
})

test('a changed grant, identity, deployment or notes cannot publish an earlier draft', async (t) => {
  const { store } = storage(t)
  for (const reason of [
    'identity',
    'handle',
    'disconnect',
    'reconnect',
    'edit',
    'deployment',
    'shutdown',
    'edit-before-skip',
    'skip',
  ]) {
    const f = fixture()
    const api = xApi()
    const stop = new AbortController()
    store.connect(connection)
    await checkProject(
      'cashmine',
      store,
      f.read,
      async () => {
        if (reason === 'identity') api.identity.id = '567'
        if (reason === 'handle') api.identity.username = 'Fillx_Official'
        if (reason === 'disconnect') store.disconnect('cashmine')
        if (reason === 'reconnect') store.connect(connection)
        if (reason === 'edit' || reason === 'edit-before-skip')
          f.release.body = 'Updated highlights'
        if (reason === 'deployment') f.runs[0]!.conclusion = 'failure'
        if (reason === 'shutdown') stop.abort()
        if (reason === 'skip' || reason === 'edit-before-skip') return
        return text
      },
      stop.signal,
      api.transport,
    )
    assert.ok(!api.requests.some((r) => r.url.endsWith('/tweets')), reason)
    if (reason === 'identity' || reason === 'handle')
      assert.equal(store.account('cashmine'), undefined)
    assert.equal(store.seen('cashmine', f.tag, sha), reason === 'skip')
  }
  assert.equal(store.status().receipts[0]?.result, 'skipped')
})

test('refresh does not revive a revoked grant and the account file must be private', (t) => {
  const { store, dir } = storage(t)
  store.connect(connection)
  const grant = store.account('cashmine')!
  store.disconnect('cashmine')
  assert.equal(store.rotate(grant, 'replacement'), false)
  assert.equal(store.claim(grant, { id: 123, sha, tag: 'v2026.12.29' }, text), false)
  chmodSync(join(dir, 'x-announcements.sqlite'), 0o644)
  assert.throws(() => openXStore(dir), /private/)
})

test('OAuth login checks state, PKCE, account and offline grant without publishing', async (t) => {
  const { store } = storage(t)
  const api = xApi()
  api.identity.username = 'fillx_official'
  const listening = Promise.withResolvers<URL>()
  const auth = connectX(
    store,
    'fillx',
    connection.clientId,
    (url) => listening.resolve(new URL(url)),
    api.transport,
    0,
  )
  const url = await listening.promise
  assert.equal(url.origin, 'https://x.com')
  const query = url.searchParams
  const callback = query.get('redirect_uri')!
  assert.equal(new URL(callback).hostname, '127.0.0.1')
  assert.equal(query.get('code_challenge_method'), 'S256')
  assert.equal(query.get('scope'), 'tweet.read tweet.write users.read offline.access')
  const state = query.get('state')!
  for (const params of ['state=wrong', 'state=' + state + '&state=wrong']) {
    const rejected = await fetch(callback + '?code=unused&' + params)
    assert.equal(rejected.status, 400)
    assert.equal(api.requests.length, 0)
  }
  const good = await fetch(callback + '?code=one-time-fixture&state=' + state)
  assert.equal(good.status, 200)
  await auth
  const params = new URLSearchParams(await api.requests[0]!.text())
  assert.equal(params.get('grant_type'), 'authorization_code')
  assert.equal(params.get('code'), 'one-time-fixture')
  assert.equal(params.get('redirect_uri'), callback)
  assert.equal(
    createHash('sha256').update(params.get('code_verifier')!).digest('base64url'),
    query.get('code_challenge'),
  )
  assert.equal(api.requests.length, 2)
  assert.equal(store.account('fillx')?.username, 'Fillx_Official')
  assert.equal(store.account('cashmine'), undefined)
})

test('signing in to the other product cannot replace either X connection', async (t) => {
  const { store } = storage(t)
  store.connect(connection)
  store.connect({ ...connection, project: 'fillx', id: '777', username: 'Fillx_Official' })
  for (const key of ['cashmine', 'fillx'] as const) {
    const before = store.account(key)
    const api = xApi()
    if (key === 'cashmine') api.identity.username = 'Fillx_Official'
    const listening = Promise.withResolvers<URL>()
    const auth = connectX(
      store,
      key,
      connection.clientId,
      (url) => listening.resolve(new URL(url)),
      api.transport,
      0,
    )
    const rejected = assert.rejects(auth, WrongAccountError)
    const { searchParams } = await listening.promise
    const callback = new URL(searchParams.get('redirect_uri')!)
    callback.searchParams.set('state', searchParams.get('state')!)
    callback.searchParams.set('code', 'one-time-fixture')
    await fetch(callback)
    await rejected
    assert.equal(api.requests.length, 2)
    assert.deepEqual(store.account(key), before)
  }
})

test('a saved grant for the wrong brand is paused before reading GitHub or calling X', async (t) => {
  const { store, dir } = storage(t)
  store.connect(connection)
  const grant = store.account('cashmine')!
  const db = new DatabaseSync(join(dir, 'x-announcements.sqlite'))
  db.exec("UPDATE connection SET username = 'Fillx_Official' WHERE project = 'cashmine'")
  db.close()
  const f = fixture()
  assert.equal(store.claim(grant, { id: 123, tag: f.tag, sha }, text), false)
  const api = xApi()
  await checkProject('cashmine', store, f.read, async () => text, signal, api.transport)
  assert.equal(store.account('cashmine'), undefined)
  assert.equal(f.requests.length, 0)
  assert.equal(api.requests.length, 0)
  assert.equal(store.status().receipts.length, 0)
})

test('background polls are silent before opt-in and isolated by project through shutdown', async (t) => {
  const { dir, store } = storage(t)
  const journal = new Store(':memory:')
  t.after(() => journal.close())
  store.connect(connection)
  const stop = new AbortController()
  const f = fixture()
  const api = xApi()
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    if (url.origin === 'https://api.x.com') {
      const response = await api.transport(input, init)
      if (url.pathname === '/2/tweets') stop.abort()
      return response
    }
    const root = 'https://api.github.com/repos/Cashmine-ai/cashmine/'
    assert.ok(input.startsWith(root))
    return Response.json(await f.read(input.slice(root.length)))
  })
  await monitorReleases(dir, models().service, {}, stop.signal, journal)
  assert.equal(api.requests.length, 0)
  assert.equal(f.requests.length, 0)
  const timeout = setTimeout(() => stop.abort(), 2000)
  t.after(() => clearTimeout(timeout))
  await monitorReleases(
    dir,
    models().service,
    { PITESER_X_ANNOUNCEMENTS: '1', PITESER_X_CASHMINE_GITHUB_TOKEN: 'read-only' },
    stop.signal,
    journal,
  )
  assert.equal(store.status().receipts[0]?.result, 'https://x.com/i/status/1001')
  assert.equal(api.requests.length, 3)
  assert.equal(journal.read('announcement', 'cashmine.123')?.status, 'posted')
})

test('a revoked authorization pauses its own product while the other can still publish', async (t) => {
  const { dir, store } = storage(t)
  const journal = new Store(':memory:')
  t.after(() => journal.close())
  store.connect(connection)
  store.connect({
    ...connection,
    project: 'fillx',
    id: '777',
    username: 'Fillx_Official',
    refresh: 'fillx-only',
  })
  const cashmine = fixture()
  const fillx = fixture('fillx')
  const stop = new AbortController()
  const posted: unknown[] = []
  const service: WritingModels = {
    ...models().service,
    async *releaseCopy(_selection, context) {
      const product = context.product
      yield !context.post ? JSON.stringify({ post: product + ' now saves your place.' }) : 'PUBLISH'
    },
  }
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const request = new Request(input, init)
    const cash = 'https://api.github.com/repos/Cashmine-ai/cashmine/'
    const terminal = 'https://api.github.com/repos/FillX-io/fillx-trading-terminal/'
    if (input.startsWith(cash)) return Response.json(await cashmine.read(input.slice(cash.length)))
    if (input.startsWith(terminal))
      return Response.json(await fillx.read(input.slice(terminal.length)))
    if (input === 'https://api.x.com/2/oauth2/token') {
      const refresh = new URLSearchParams(await request.text()).get('refresh_token')
      if (refresh === connection.refresh) return new Response('revoked', { status: 401 })
      assert.equal(refresh, 'fillx-only')
      return Response.json({ access_token: 'fillx-access', refresh_token: 'fillx-rotated' })
    }
    assert.equal(request.headers.get('authorization'), 'Bearer fillx-access')
    if (input === 'https://api.x.com/2/users/me')
      return Response.json({ data: { id: '777', username: 'fillx_official' } })
    assert.equal(input, 'https://api.x.com/2/tweets')
    posted.push(await request.json())
    setImmediate(() => stop.abort())
    return Response.json({ data: { id: '234' } }, { status: 201 })
  })
  const timeout = setTimeout(() => stop.abort(), 2000)
  t.after(() => clearTimeout(timeout))
  await monitorReleases(
    dir,
    service,
    {
      PITESER_X_ANNOUNCEMENTS: '1',
      PITESER_X_CASHMINE_GITHUB_TOKEN: 'a',
      PITESER_X_FILLX_GITHUB_TOKEN: 'b',
    },
    stop.signal,
    journal,
  )
  assert.deepEqual(posted, [{ text: 'FillX now saves your place.' }])
  assert.equal(store.account('cashmine'), undefined)
  assert.equal(store.account('fillx')?.refresh, 'fillx-rotated')
  assert.equal(store.status().receipts[0]?.username, 'Fillx_Official')
  assert.match(JSON.stringify(store.status()), /Posting paused/)
  assert.equal(journal.read('announcement', 'fillx.123')?.status, 'posted')
  assert.equal(journal.read('announcement', 'cashmine.123'), undefined)
})
