import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { SlackArchive } from '@piteser/slack/archive'
import { openSlackPersonal } from '@piteser/slack/personal'
import { messagesApi } from '../apps/web/server/app.ts'
import { cookieName, Pairing } from '../apps/web/server/pairing.ts'
import manifest from '../manifest.slack-personal.json' with { type: 'json' }

const credentials = { teamId: 'TTEST', ownerId: 'UOWNER', userToken: 'xoxp-test-only' }
const room = { id: 'DDM', is_im: true, user: 'USAM' }
const message = (ts: string, text: string) => ({ type: 'message', user: 'USAM', ts, text })
const next = (cursor: string) => ({ response_metadata: { next_cursor: cursor } })
const ok = (data: object) => Response.json({ ok: true, ...data })
const fail = (error: string) => Response.json({ ok: false, error })
const all = { search: '' }
const minute = 60000

async function fixture(
  t: TestContext,
  response: (method: string, args: Record<string, string>) => Response | Promise<Response>,
  people = false,
) {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-slack-archive-'))
  const calls: { method: string; args: Record<string, string> }[] = []
  const scopes = manifest.oauth_config.scopes.user.filter(
    (scope) => people || scope !== 'users:read',
  )
  const connect = () =>
    openSlackPersonal(credentials, async (url, init) => {
      const method = new URL(url).pathname.slice('/api/'.length)
      if (method === 'auth.test')
        return Response.json(
          { ok: true, user_id: credentials.ownerId, team_id: credentials.teamId },
          { headers: { 'x-oauth-scopes': scopes.join(',') } },
        )
      const args = Object.fromEntries(
        new URLSearchParams(typeof init?.body === 'string' ? init.body : ''),
      )
      calls.push({ method, args })
      return response(method, args)
    })
  let reader = await connect()
  let now = 1711000100000
  const open = () => new SlackArchive(directory, reader, () => now)
  let archive = open()
  t.after(async () => {
    archive.close()
    await rm(directory, { recursive: true, force: true })
  })
  return {
    directory,
    calls,
    get reader() {
      return reader
    },
    get now() {
      return now
    },
    get archive() {
      return archive
    },
    async restart() {
      archive.close()
      reader = await connect()
      archive = open()
    },
    async advance(steps = 1, ms = 4000) {
      for (let i = 0; i < steps; i++) {
        now += ms
        await archive.step()
      }
    },
  }
}

test('Slack backfill resumes across process restarts and expired history and thread cursors', async (t) => {
  const root = {
    ...message('1711000000.000005', 'Private "proposal" from <@USAM>'),
    reply_count: 2,
  }
  const reply = { ...message('1711000000.000006', 'First reply'), thread_ts: root.ts }
  const earlier = {
    ...message('1711000000.000004', ''),
    raw: 'private-payload',
    files: [{ id: 'FFILE', name: 'Budget.xlsx', url_private: 'private-download' }],
  }
  const f = await fixture(
    t,
    (method, args) => {
      if (args.cursor) return fail('invalid_cursor')
      if (method === 'conversations.list') return ok({ channels: [room] })
      if (method === 'users.list') return ok({ members: [{ id: 'USAM', real_name: 'Sam Lee' }] })
      if (method === 'conversations.history')
        return args.latest
          ? ok({ messages: [earlier] })
          : ok({ messages: [root], ...next('old-history') })
      if (method === 'conversations.replies')
        return args.oldest
          ? ok({
              messages: [
                root,
                { ...message('1711000000.000007', 'Second reply'), thread_ts: root.ts },
              ],
            })
          : ok({ messages: [root, reply], ...next('old-replies') })
      throw new Error('Unexpected method')
    },
    true,
  )
  await f.advance()
  assert.equal(f.archive.status().mode, 'off')
  assert.equal(f.calls.length, 0)
  f.archive.control('start')
  await f.advance(3)
  assert.equal(f.archive.status().messages, 1)
  assert.equal(f.archive.status().threads, 1)
  await f.restart()
  assert.equal(f.archive.status().mode, 'running')
  await f.advance(7)
  assert.deepEqual(
    new Set(f.calls.map(({ args }) => args.cursor).filter(Boolean)),
    new Set(['old-history', 'old-replies']),
  )
  assert.equal(f.calls.find(({ args }) => args.latest)?.args.latest, root.ts)
  assert.equal(f.calls.find(({ args }) => args.oldest)?.args.oldest, reply.ts)
  const { messages, threads, complete, failures } = f.archive.status()
  assert.deepEqual([messages, threads, complete, failures], [4, 0, 1, 0])
  assert.deepEqual(
    f.archive.search(all).items.map(({ message }) => message.id),
    ['1711000000.000007', reply.ts, root.ts, earlier.ts],
  )
  assert.deepEqual(
    f.archive
      .search({ ...all, channel: room.id, thread: root.ts })
      .items.map(({ message }) => message.text),
    [root.text, reply.text, 'Second reply'],
  )
  assert.equal(f.archive.search({ search: '"PROPOSAL"' }).items[0]?.room.name, 'Sam Lee')
  assert.equal(f.archive.search({ search: 'ly' }).items.length, 2)
  assert.equal(f.archive.search({ search: 'budget.xls' }).items[0]?.message.senderLabel, 'Sam Lee')
  assert.equal(f.archive.search({ search: 'proposal OR reply' }).items.length, 0)
  assert.deepEqual(await readdir(f.directory), ['slack-personal'])
  const folder = join(f.directory, 'slack-personal')
  const file = join(folder, (await readdir(folder))[0]!)
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.doesNotMatch(
    (await readFile(file)).toString(),
    /xoxp-test-only|private-payload|private-download/,
  )
  const other = new SlackArchive(f.directory, {
    ...f.reader,
    account: { ...f.reader.account, id: 'TOTHER:UOWNER' },
  })
  try {
    assert.equal(other.status().mode, 'off')
    assert.deepEqual(other.search(all).items, [])
  } finally {
    other.close()
  }
})

test('search pages use the exact timestamp and channel even with ties and repeated imports', async (t) => {
  const batch = Array.from({ length: 51 }, (_, i) =>
    message('1711000000.' + String(100050 - i), 'Result ' + i),
  )
  const f = await fixture(t, (method) =>
    method === 'conversations.list'
      ? ok({ channels: [room, { id: 'CARCH', name: 'archive', is_archived: true }] })
      : ok({ messages: batch }),
  )
  f.archive.control('start')
  await f.advance(3)
  const ids = new Set<string>()
  let page = f.archive.search({ search: 'result' })
  for (;;) {
    for (const { room, message } of page.items) ids.add(room.id + message.id)
    if (!page.next) break
    assert.equal(page.items.length, 50)
    page = f.archive.search({ search: 'result', before: page.next })
  }
  assert.equal(ids.size, 102)
  await f.advance(1, 6 * minute)
  await f.advance(3)
  assert.equal(f.archive.status().messages, 102)
  assert.equal(
    f.archive.search({ search: 'Result 45', channel: 'CARCH' }).items[0]?.room.archived,
    true,
  )
})

test('rate limits survive restarts, retries keep the checkpoint and other Slack methods can proceed', async (t) => {
  let attempt = 0
  const f = await fixture(t, (method) => {
    if (method === 'conversations.list') return ok({ channels: [room] })
    if (method === 'users.list') return ok({ members: [] })
    if (++attempt === 1)
      return Response.json(
        { ok: false, error: 'ratelimited' },
        { status: 429, headers: { 'retry-after': '400' } },
      )
    return ok({ messages: [message('1711000000.012300', 'ok')] })
  })
  f.archive.control('start')
  await f.advance(2)
  assert.equal(f.archive.status().retryAt, f.now + 400000)
  await f.restart()
  await f.advance(1, 6 * minute)
  assert.equal(f.calls.at(-1)?.method, 'conversations.list')
  await f.advance()
  assert.equal(attempt, 1)
  // A fresh client also loses its in-memory throttle on process restart.
  f.archive.control('pause')
  assert.equal(f.archive.status().mode, 'paused')
  await f.advance(1, minute)
  assert.equal(attempt, 1)
  await f.restart()
  assert.equal(f.archive.status().mode, 'paused')
  assert.equal(f.archive.status().retryAt, 0)
  f.archive.control('resume')
  await f.advance()
  assert.equal(attempt, 2)
  assert.equal(f.archive.status().messages, 1)
})

test('new and edited messages, older replies, deletions and lost conversations reconcile on successful passes', async (t) => {
  const root = { ...message('1711000000.000001', 'old proposal'), reply_count: 1 }
  let revision = 0
  const f = await fixture(t, (method, args) => {
    if (method === 'conversations.list') {
      if (revision === 3)
        return args.cursor ? fail('internal_error') : ok({ channels: [], ...next('more') })
      return ok({ channels: revision === 4 ? [] : [room] })
    }
    if (method === 'conversations.replies')
      return ok({
        messages: [
          root,
          {
            ...message('1711000001.000000', revision < 2 ? 'old answer' : 'edited answer'),
            thread_ts: root.ts,
          },
        ],
      })
    return ok({
      messages:
        revision === 0
          ? [root, message('1710999999.000000', 'oldest')]
          : [message('1711000002.000000', 'newest'), { ...root, text: 'updated proposal' }],
    })
  })
  f.archive.control('start')
  await f.advance(3)
  assert.equal(f.archive.status().messages, 3)
  revision = 1
  await f.advance(1, 6 * minute)
  await f.advance(2)
  assert.equal(f.archive.search({ search: 'old proposal' }).items.length, 0)
  assert.equal(f.archive.search({ search: 'updated proposal' }).items.length, 1)
  assert.equal(f.archive.status().messages, 4)
  revision = 2
  await f.advance(1, 1440 * minute)
  await f.advance(5)
  assert.equal(f.archive.search({ search: 'oldest' }).items.length, 0)
  assert.equal(f.archive.search({ search: 'edited answer' }).items.length, 1)
  assert.equal(f.archive.search({ search: 'old answer' }).items.length, 0)
  revision = 3
  await f.advance(1, 6 * minute)
  await f.advance(2)
  assert.equal(f.archive.status().failures, 1)
  assert.equal(f.archive.status().messages, 3)
  revision = 4
  await f.advance(1, minute)
  assert.equal(f.archive.status().messages, 0)
  assert.equal(f.archive.status().failures, 0)
  assert.deepEqual(f.archive.search(all).items, [])
})

test('a pause or clear during a pending request discards late messages and cancels pending work', async (t) => {
  let pending = Promise.withResolvers<Response>()
  const f = await fixture(t, (method) =>
    method === 'conversations.list' ? ok({ channels: [room] }) : pending.promise,
  )
  f.archive.control('start')
  await f.advance()
  for (const action of ['pause', 'clear'] as const) {
    const page = f.advance()
    assert.equal(f.calls.at(-1)?.method, 'conversations.history')
    f.archive.control(action)
    pending.resolve(ok({ messages: [message('1711000000.000000', 'late')] }))
    await page
    assert.deepEqual(f.archive.search(all).items, [])
    pending = Promise.withResolvers<Response>()
    if (action === 'pause') f.archive.control('resume')
  }
  assert.equal(f.archive.status().mode, 'off')
  await f.restart()
  await f.advance()
  assert.equal(f.calls.length, 3)
  assert.equal(f.archive.status().rooms, 0)
})

test('a revoked grant blocks searching stored messages and stops further reads', async (t) => {
  let revoked = false
  const f = await fixture(t, (method) =>
    revoked
      ? fail('token_revoked')
      : method === 'conversations.list'
        ? ok({ channels: [room] })
        : ok({ messages: [message('1711000000.000000', 'private')] }),
  )
  f.archive.control('start')
  await f.advance(2)
  assert.equal(f.archive.status().messages, 1)
  revoked = true
  await f.advance(1, 6 * minute)
  assert.equal(f.archive.status().mode, 'blocked')
  assert.throws(() => f.archive.search(all), /Reconnect/)
  await f.advance(2)
  assert.equal(f.calls.length, 3)
  f.archive.control('clear')
  assert.equal(f.archive.status().messages, 0)
})

test('archive controls and searches are bound to the paired device, origin and verified account', async (t) => {
  const f = await fixture(t, (method) =>
    method === 'conversations.list'
      ? ok({ channels: [room] })
      : ok({ messages: [message('1711000000.000000', 'private')] }),
  )
  const origin = 'https://paired.example'
  const url = origin + '/api/slack-personal'
  const pairing = new Pairing({ file: join(f.directory, 'pairing.sqlite'), origin })
  t.after(() => pairing.close())
  const token = pairing.pair(pairing.issue())!
  const headers = {
    origin,
    'x-forwarded-proto': 'https',
    'x-piteser': 'messages',
    'content-type': 'application/json',
    cookie: cookieName + '=' + token,
  }
  const client = { ...f.reader, archive: f.archive }
  const app = messagesApi(
    f.directory,
    null,
    undefined,
    undefined,
    pairing,
    undefined,
    undefined,
    client,
  )
  const post = (data: object, extra = {}) =>
    app.request(url + '/archive', {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify({ account: f.reader.account.id, ...data }),
    })
  const start = { action: 'start' }
  assert.equal((await post(start, { cookie: '' })).status, 401)
  assert.equal((await post(start, { origin: 'https://wrong.example' })).status, 403)
  assert.equal((await post(start, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await post({ ...start, account: 'TOTHER:UOWNER' })).status, 409)
  assert.equal((await post({ ...start, channel: 'DDM' })).status, 400)
  assert.equal((await post({ action: 'search', search: '', thread: '1.2' })).status, 400)
  assert.equal(
    (await post({ action: 'search', search: '', before: { ts: 'bad', channel: 'DDM' } })).status,
    400,
  )
  for (const sample of [null, {}]) {
    const local = messagesApi(
      f.directory,
      sample,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      client,
    )
    const res = await local.request('http://localhost/api/slack-personal/archive', {
      method: 'POST',
      headers: { ...headers, origin: 'http://localhost' },
      body: JSON.stringify(start),
    })
    assert.equal(res.status, 403)
  }
  assert.equal(f.archive.status().mode, 'off')
  assert.equal((await post(start)).status, 200)
  await f.advance(2)
  assert.equal((await post({ action: 'pause' })).status, 200)
  const read = await post({ action: 'search', search: 'private' })
  assert.equal(read.status, 200)
  assert.equal(read.headers.get('Cache-Control'), 'no-store')
  assert.match(await read.text(), /private/)
  const status = await app.request(url + '/status', { headers })
  assert.match(await status.text(), /"mode":"paused"/)
  assert.deepEqual((await readdir(f.directory)).sort(), ['pairing.sqlite', 'slack-personal'])
  assert.deepEqual(
    f.calls.map((call) => call.method),
    ['conversations.list', 'conversations.history'],
  )
  pairing.revoke(token)
  assert.equal((await post({ action: 'search', search: '' })).status, 401)
  assert.equal((await post({ action: 'clear' })).status, 401)
  assert.equal(f.archive.status().messages, 1)
})

test('the listener worker stays idle until started and automatically resumes an active backfill', async (t) => {
  const f = await fixture(t, (method) =>
    method === 'conversations.list'
      ? ok({ channels: [room] })
      : ok({ messages: [message('1711000000.000000', 'saved')] }),
  )
  f.archive.startWorker()
  await delay(25)
  assert.equal(f.calls.length, 0)
  f.archive.control('start')
  for (let i = 0; i < 100 && !f.archive.status().listed; i++) await delay(10)
  assert.equal(f.archive.status().rooms, 1)
  await f.restart()
  f.archive.startWorker()
  for (let i = 0; i < 100 && !f.archive.status().complete; i++) await delay(10)
  assert.equal(f.archive.status().messages, 1)
  assert.deepEqual(
    f.calls.map(({ method }) => method),
    ['conversations.list', 'conversations.history'],
  )
})

test('broadcast replies stay searchable when the parent is no longer available', async (t) => {
  const broadcast = {
    ...message('1711000001.000000', 'Shared in channel'),
    thread_ts: '1711000000.000000',
    subtype: 'thread_broadcast',
  }
  const f = await fixture(t, (method) => {
    if (method === 'conversations.list') return ok({ channels: [room] })
    if (method === 'conversations.replies') return fail('thread_not_found')
    return ok({ messages: [broadcast] })
  })
  f.archive.control('start')
  await f.advance(3)
  assert.equal(f.archive.status().threads, 0)
  assert.equal(f.archive.search({ search: 'Shared' }).items[0]?.message.id, broadcast.ts)
  f.archive.control('clear')
  await f.restart()
  assert.deepEqual(f.archive.search({ search: 'Shared' }).items, [])
  f.archive.control('start')
  await f.advance(3)
  assert.equal(f.archive.search({ search: 'Shared' }).items.length, 1)
})

test('recent sync closes multi-page gaps after a restart, retries failed pages and drops a denied room', async (t) => {
  const initial = message('1711000000.000001', 'Original')
  let revision = 0
  const f = await fixture(t, (method, args) => {
    if (method === 'conversations.list') return ok({ channels: [room] })
    if (!revision) return ok({ messages: [initial] })
    if (revision === 3) return fail('not_in_channel')
    if (!args.cursor)
      return ok({ messages: [message('1711000000.000003', 'Just now')], ...next('gap') })
    if (revision === 1) return fail('internal_error')
    return ok({
      messages: [message('1711000000.000002', 'In between'), initial],
      ...next('earlier'),
    })
  })
  f.archive.control('start')
  await f.advance(2)
  revision = 1
  await f.advance(1, 6 * minute)
  await f.advance()
  assert.equal(f.archive.status().messages, 2)
  await f.restart()
  await f.advance()
  assert.equal(f.archive.status().failures, 1)
  revision = 2
  await f.advance(1, minute)
  assert.deepEqual(
    f.archive.search(all).items.map(({ message }) => message.text),
    ['Just now', 'In between', 'Original'],
  )
  assert.equal(f.archive.status().failures, 0)
  assert.deepEqual(f.calls.map(({ args }) => args.cursor).filter(Boolean), ['gap', 'gap'])
  revision = 3
  await f.advance(1, 6 * minute)
  await f.advance()
  assert.deepEqual(f.archive.search(all).items, [])
  assert.equal(f.archive.status().rooms, 0)
})
