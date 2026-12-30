import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Agent, Store, type Models } from '@piteser/agent'
import { readReply, runInput, RunRejected } from '@piteser/ag-ui'
import {
  type ChatContext,
  type HistoryPage,
  type MemoryHistoryPreview,
  type NotificationPreferences,
  type Workspace,
} from '@piteser/core'
import { generateVAPIDKeys } from 'web-push'
import { Sessions } from '../apps/bot/src/http/sessions.ts'
import { listen } from '../apps/bot/src/http/web.ts'

const publicOrigin = 'https://piteser.example'
const input = (runId: string, prompt = 'Hello') =>
  runInput({ runId, threadId: 'chat', prompt, provider: 'cod', model: 'test' })
const ignore = () => {}

async function fixture(t: TestContext, generate?: Models['generate']) {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-web-'))
  await mkdir(join(directory, 'assets'))
  await Promise.all([
    writeFile(join(directory, 'index.html'), '<main>Piteser</main>'),
    writeFile(join(directory, 'sw.js'), '// worker'),
    writeFile(join(directory, 'app.webmanifest'), '{}'),
    writeFile(join(directory, 'assets', 'app-abc12.js'), '// app'),
  ])
  const calls: ChatContext[] = []
  const store = new Store(':memory:')
  const agent = new Agent(
    store,
    {
      providers: () => [
        { id: 'cod', label: 'Test', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate(context, signal) {
        calls.push(context)
        if (generate) yield* generate(context, signal)
        else {
          yield 'Hi '
          yield '👋'
        }
      },
    },
    { connections: [], lookup: async () => assert.fail('Unexpected lookup') },
    { slack: true, telegram: true },
  )
  const server = await listen(agent, {
    port: 0,
    directory,
    publicOrigin,
  })
  const sessions = new Sessions(store)
  t.after(async () => {
    await server.stop()
    await agent.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { origin } = server
  function call(path: string, cookie = '', method = 'GET', value?: unknown) {
    return fetch(origin + path, {
      method,
      headers: { origin, cookie, 'content-type': 'application/json; charset=utf-8' },
      ...(value === undefined ? {} : { body: JSON.stringify(value) }),
      signal: AbortSignal.timeout(5000),
    })
  }
  const post = (path: string, cookie: string, value: unknown) => call(path, cookie, 'POST', value)
  async function pair(previous = '') {
    const code = sessions.issue()
    const response = await post('/api/session', previous, { code })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { paired: true })
    const header = response.headers.get('set-cookie')!
    assert.match(header, /^piteser=.+; HttpOnly; SameSite=Strict; Path=\//)
    const cookie = header.split(';')[0]!
    return { cookie, code }
  }
  return { origin, agent, store, sessions, calls, call, post, pair }
}

test('the PWA shell and worker use no-store while built assets are immutable', async (t) => {
  const { call } = await fixture(t)
  const index = await call('/')
  assert.equal(await index.text(), '<main>Piteser</main>')
  assert.match(index.headers.get('content-type') ?? '', /^text\/html/)
  assert.equal(index.headers.get('cache-control'), 'no-store')
  assert.equal(index.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(index.headers.get('referrer-policy'), 'no-referrer')
  assert.match(index.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/)
  assert.equal((await call('/sw.js')).headers.get('cache-control'), 'no-store')
  assert.equal(
    (await call('/app.webmanifest')).headers.get('content-type'),
    'application/manifest+json',
  )
  const asset = await call('/assets/app-abc12.js')
  assert.equal(await asset.text(), '// app')
  assert.match(asset.headers.get('cache-control') ?? '', /immutable/)
  assert.equal((await call('/missing.js')).status, 404)
  assert.equal((await call('/', '', 'POST')).status, 404)
})

test('pairing is one-time, rotates the previous browser session and leaves other devices alone', async (t) => {
  const { call, post, pair } = await fixture(t)
  assert.deepEqual(await (await call('/api/session')).json(), { paired: false })
  for (const path of [
    '/api/state',
    '/api/events',
    '/api/notifications',
    '/api/notifications/preferences',
    '/api/threads/chat',
    '/api/memory/history',
  ]) {
    assert.equal((await call(path)).status, 401)
  }
  for (const path of [
    '/api/commands',
    '/api/timeline',
    '/api/agent',
    '/api/notifications',
    '/api/notifications/test',
    '/api/notifications/preferences',
  ]) {
    assert.equal((await post(path, '', {})).status, 401)
  }
  const phone = await pair()
  const timeline = await post('/api/timeline', phone.cookie, {})
  assert.equal(timeline.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await timeline.json(), { runs: [] })
  assert.equal((await post('/api/timeline', phone.cookie, { before: 0 })).status, 400)
  assert.equal((await post('/api/session', '', { code: phone.code })).status, 401)
  const other = await pair()
  const replacement = await pair(phone.cookie)
  assert.equal((await call('/api/state', phone.cookie)).status, 401)
  assert.deepEqual(await (await call('/api/session', replacement.cookie)).json(), { paired: true })
  const logout = await call('/api/session', replacement.cookie, 'DELETE')
  assert.match(logout.headers.get('set-cookie') ?? '', /Max-Age=0/)
  assert.equal((await call('/api/state', replacement.cookie)).status, 401)
  assert.equal((await call('/api/state', other.cookie)).status, 200)
})

test('paired history review accepts only the current server suggestions and exposes no transcript', async (t) => {
  const { agent, calls, call, post, pair, store } = await fixture(t)
  const { cookie } = await pair()
  const prompt = 'I like short answers.'
  await agent.run(
    { threadId: 'old-chat', runId: 'old-turn', prompt, model: 'test', provider: 'cod' },
    'web',
    ignore,
  )
  assert.deepEqual(store.list('memory'), [])
  const path = '/api/memory/history'
  const response = await call(path, cookie)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const preview = (await response.json()) as MemoryHistoryPreview
  assert.equal(preview.checked, 1)
  assert.equal(preview.candidates[0]?.text, prompt)
  assert.doesNotMatch(JSON.stringify(preview), /old-chat|old-turn|Hi 👋/)
  const command = {
    type: 'memory.import',
    revision: preview.revision,
    ids: [preview.candidates[0]!.id],
  }
  const submit = (value: unknown) =>
    post('/api/commands', cookie, { requestId: 'review', command: value })
  for (const extra of [
    { text: 'Unexpected' },
    { source: 'slack' },
    { ids: [] },
    { ids: Array(101).fill('one') },
  ]) {
    assert.equal((await submit({ ...command, ...extra })).status, 400)
  }
  assert.equal((await submit({ ...command, ids: ['unknown'] })).status, 409)
  assert.equal(store.revision, preview.revision)
  assert.equal((await submit(command)).status, 200)
  assert.equal((await submit(command)).status, 409)
  assert.deepEqual(
    store.list('memory').map((item) => item.text),
    [prompt],
  )
  assert.equal(calls.length, 1)
  await agent.dispatch('pause', { type: 'memory.automatic', enabled: false }, 'web')
  assert.equal((await call(path, cookie)).status, 409)
  await call('/api/session', cookie, 'DELETE')
  assert.equal((await call(path, cookie)).status, 401)
})

test('HTTPS upgrades preserve console links on the configured public origin', async (t) => {
  const { origin } = await fixture(t)
  for (const path of ['/console', '/console/agents/?id=planner', '/console/unknown/']) {
    const req = request(origin + path, {
      headers: { host: new URL(publicOrigin).host, 'x-forwarded-proto': 'http' },
      signal: AbortSignal.timeout(4000),
    })
    const response = once(req, 'response')
    req.end()
    const [res] = await response
    res.resume()
    assert.equal(res.statusCode, 308)
    assert.equal(res.headers.location, publicOrigin + (path === '/console/unknown/' ? '/' : path))
  }
})

test('the proxy must preserve Host and the expected origin for pairing', async (t) => {
  const { origin, sessions } = await fixture(t)
  const code = sessions.issue()
  const localHost = new URL(origin).host
  const externalHost = new URL(publicOrigin).host
  function pairVia(host: string, headers: Record<string, string>) {
    return new Promise<{ status: number | undefined; cookie: string | undefined }>(
      (resolve, reject) => {
        const req = request(
          origin + '/api/session',
          {
            method: 'POST',
            headers: { host, 'content-type': 'application/json', ...headers },
            signal: AbortSignal.timeout(4000),
          },
          (response) => {
            response.resume()
            response.once('end', () =>
              resolve({ status: response.statusCode, cookie: response.headers['set-cookie']?.[0] }),
            )
          },
        )
        req.on('error', reject)
        req.end(JSON.stringify({ code }))
      },
    )
  }
  assert.equal((await pairVia(localHost, {})).status, 403)
  assert.equal(
    (await pairVia(localHost, { origin: publicOrigin, 'x-forwarded-host': externalHost })).status,
    403,
  )
  assert.equal((await pairVia('unconfigured.example', { origin: publicOrigin })).status, 403)
  const paired = await pairVia(externalHost, { origin: publicOrigin })
  assert.equal(paired.status, 200)
  assert.match(
    paired.cookie ?? '',
    /^__Host-piteser=.*; HttpOnly; SameSite=Strict; Path=\/; .*; Secure$/,
  )
})

test('push preferences are opt-in and revoked with the paired session', async (t) => {
  const { call, post, pair, store } = await fixture(t)
  const { cookie } = await pair()
  const other = await pair()
  const path = '/api/notifications'
  const info = async (session: string) =>
    (await call(path, session)).json() as Promise<{ publicKey: string; subscribed: boolean }>
  const initial = await info(cookie)
  assert.equal(initial.subscribed, false)
  const preferences = path + '/preferences'
  const settings = { timeZone: 'Asia/Bangkok', digestAt: '08:00', quiet: null }
  assert.equal((await post(preferences, cookie, { ...settings, session: 'other' })).status, 400)
  const response = await post(preferences, cookie, settings)
  const saved = (await response.json()) as NotificationPreferences
  const second = (await (await call(preferences, other.cookie)).json()) as NotificationPreferences
  assert.deepEqual(saved.settings, settings)
  assert.equal(second.settings, null)
  assert.ok(initial.publicKey)
  assert.deepEqual(await (await post(path + '/test', cookie, {})).json(), { accepted: false })
  assert.equal((await post(path, cookie, {})).status, 400)
  const device = {
    endpoint: 'https://web.push.apple.com/PiteserTest',
    keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') },
  }
  assert.deepEqual(await (await post(path, cookie, device)).json(), { subscribed: true })
  assert.equal((await info(cookie)).subscribed, true)
  assert.deepEqual(await info(other.cookie), initial)
  assert.deepEqual(await (await call(path, cookie, 'DELETE')).json(), { subscribed: false })
  await post(path, cookie, device)
  assert.equal((await info(cookie)).subscribed, true)
  await call('/api/session', cookie, 'DELETE')
  assert.equal((await call(path, cookie)).status, 401)
  assert.equal((await call(preferences, cookie)).status, 401)
  assert.deepEqual(store.db.prepare('SELECT session FROM notification_preferences').all(), [])
  assert.deepEqual(store.db.prepare('SELECT id FROM push_subscriptions').all(), [])
})

function eventReader(response: Response) {
  assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/)
  assert.equal(response.headers.get('x-accel-buffering'), 'no')
  const reader = response.body!.getReader()
  let buffer = ''
  const decoder = new TextDecoder()
  return async () => {
    while (!buffer.includes('\n\n')) {
      const { done, value } = await reader.read()
      if (done) return null
      buffer += decoder.decode(value, { stream: true })
    }
    const delimiter = buffer.indexOf('\n\n')
    const event = buffer.slice(0, delimiter)
    buffer = buffer.slice(delimiter + 2)
    return event
  }
}

test('revision events reflect commands from every channel and stop when the session is revoked', async (t) => {
  const { agent, call, post, pair, store } = await fixture(t)
  const { cookie } = await pair()
  const next = eventReader(await call('/api/events', cookie))
  assert.equal(await next(), 'event: revision\ndata: 0')
  const request = { requestId: 'delivery', command: { type: 'task.create', title: 'Private task' } }
  const created = await post('/api/commands', cookie, request)
  assert.equal(created.status, 200)
  assert.deepEqual(await created.json(), { message: 'Added task “Private task”.' })
  assert.equal(await next(), 'event: revision\ndata: 1')
  assert.equal((await post('/api/commands', cookie, request)).status, 409)
  assert.equal(store.has('web:delivery'), true)
  await agent.dispatch('delivery', { type: 'memory.save', text: 'Private memory' }, 'telegram')
  assert.equal(await next(), 'event: revision\ndata: 2')
  await agent.dispatch('delivery', { type: 'task.create', title: 'Slack task' }, 'slack')
  assert.equal(await next(), 'event: revision\ndata: 3')
  const snapshot = await call('/api/state', cookie)
  assert.equal(snapshot.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await snapshot.json(), agent.snapshot())
  assert.equal(store.list('task').length, 2)
  await call('/api/session', cookie, 'DELETE')
  assert.equal(await next(), null)
})

test('request validation rejects invalid JSON, commands and AG-UI messages without starting work', async (t) => {
  const { origin, call, post, pair, store, calls } = await fixture(t)
  const { cookie } = await pair()
  const raw = (body: string, media = 'application/json') =>
    fetch(origin + '/api/commands', {
      method: 'POST',
      headers: { cookie, origin, 'content-type': media },
      body,
      signal: AbortSignal.timeout(4000),
    })
  assert.equal((await raw('{}', 'text/plain')).status, 415)
  assert.equal((await raw('{')).status, 400)
  assert.equal((await raw('x'.repeat(128 * 1024 + 1))).status, 413)
  assert.equal(
    (
      await post('/api/commands', cookie, {
        requestId: 'task',
        command: { type: 'task.create', title: ' ' },
      })
    ).status,
    400,
  )
  for (const value of [
    {},
    { ...input('one'), messages: [] },
    { ...input('two'), messages: [{ id: 'two', role: 'assistant', content: 'answer' }] },
    { ...input('three'), forwardedProps: { provider: 'missing', model: 'test' } },
  ]) {
    const response = await post('/api/agent', cookie, value)
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error: 'Invalid AG-UI run.' })
  }
  assert.equal((await call('/api/threads/unknown', cookie)).status, 404)
  assert.equal((await call('/api/other', cookie)).status, 404)
  assert.equal(calls.length, 0)
  assert.equal(store.revision, 0)
})

test('the PWA decoder reads a complete AG-UI reply from the real HTTP listener', async (t) => {
  const { call, post, pair, calls, store } = await fixture(t)
  const { cookie } = await pair()
  const run = input('one')
  const response = await post('/api/agent', cookie, {
    ...run,
    messages: [{ id: 'earlier', role: 'assistant', content: 'provided history' }, ...run.messages],
    state: {
      memories: ['provided context'],
      capabilities: { slack: false, telegram: false, search: ['gmail'] },
    },
  })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/)
  const raw = response.clone().text()
  const deltas: string[] = []
  await readReply(response, (delta) => deltas.push(delta))
  assert.deepEqual(deltas, ['Hi ', '👋'])
  const events = (await raw)
    .trim()
    .split('\n\n')
    .map((line) => JSON.parse(line.slice('data: '.length)))
  assert.deepEqual(events, [
    { type: 'RUN_STARTED', threadId: 'chat', runId: 'one' },
    { type: 'TEXT_MESSAGE_START', messageId: 'one-reply', role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'one-reply', delta: 'Hi ' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'one-reply', delta: '👋' },
    { type: 'TEXT_MESSAGE_END', messageId: 'one-reply' },
    { type: 'RUN_FINISHED', threadId: 'chat', runId: 'one' },
  ])
  assert.equal(calls[0]?.prompt, 'Hello')
  assert.deepEqual(calls[0]?.history, [])
  assert.deepEqual(calls[0]?.memories, [])
  const channels = { slack: true, telegram: true }
  assert.partialDeepStrictEqual(await (await call('/api/state', cookie)).json(), channels)
  assert.deepEqual(calls[0]?.capabilities, { ...channels, search: [] })
  const thread = await call('/api/threads/chat', cookie)
  assert.deepEqual(await thread.json(), store.read('thread', 'chat'))
  assert.equal(store.read('thread', 'chat')?.turns[0]?.reply, 'Hi 👋')
  await assert.rejects(
    readReply(await post('/api/agent', cookie, run), ignore),
    (error: unknown) =>
      error instanceof Error &&
      !(error instanceof RunRejected) &&
      /Already processed/.test(error.message),
  )
  assert.equal(calls.length, 1)
})

test('only a confirmed missing receipt marks a run as safe to retry', async (t) => {
  const { post, pair, agent, calls } = await fixture(t)
  const { cookie } = await pair()
  const invalid = { ...input('rejected'), forwardedProps: { provider: 'cod', model: 'missing' } }
  await assert.rejects(readReply(await post('/api/agent', cookie, invalid), ignore), RunRejected)
  assert.equal(agent.hasRun('web', 'rejected'), false)
  t.mock.method(agent, 'hasRun', () => {
    throw new Error('private diagnostic')
  })
  await assert.rejects(
    readReply(await post('/api/agent', cookie, invalid), ignore),
    (error: unknown) =>
      error instanceof Error &&
      !(error instanceof RunRejected) &&
      error.message === 'Choose an available model.',
  )
  assert.equal(calls.length, 0)
})

test(
  'model errors and explicit stop are terminal AG-UI errors without provider details',
  { timeout: 8000 },
  async (t) => {
    const started = Promise.withResolvers<void>()
    const { post, pair, store } = await fixture(t, async function* (context, signal) {
      if (context.prompt === 'fail') throw new Error('private provider diagnostic')
      yield 'working'
      started.resolve()
      await once(signal, 'abort')
      signal.throwIfAborted()
    })
    const { cookie } = await pair()
    const failed = await post('/api/agent', cookie, input('first', 'fail'))
    await assert.rejects(
      readReply(failed, ignore),
      (error: unknown) =>
        error instanceof Error &&
        !(error instanceof RunRejected) &&
        /model could not reply/.test(error.message) &&
        !error.message.includes('diagnostic'),
    )
    const pending = await post('/api/agent', cookie, input('second'))
    await started.promise
    const stopped = await post('/api/commands', cookie, {
      requestId: 'cancel',
      command: { type: 'run.cancel', id: 'second' },
    })
    assert.equal(stopped.status, 200)
    await assert.rejects(readReply(pending, ignore), /Run stopped/)
    assert.deepEqual(
      store.read('thread', 'chat')?.turns.map((turn) => turn.status),
      ['failed', 'cancelled'],
    )
  },
)

test(
  'a disconnected mobile client can recover the completed reply without starting a second run',
  { timeout: 8000 },
  async (t) => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const { call, post, pair, store, calls } = await fixture(t, async function* () {
      yield 'before '
      started.resolve()
      await release.promise
      yield 'after'
    })
    const { cookie } = await pair()
    const terminal = Promise.withResolvers<string>()
    store.subscribe((notice) => {
      if (['run.completed', 'run.cancelled', 'run.failed'].includes(notice.type))
        terminal.resolve(notice.type)
    })
    try {
      const response = await post('/api/agent', cookie, input('offline'))
      await started.promise
      await response.body?.cancel()
      const current = await call('/api/threads/chat', cookie)
      assert.deepEqual(await current.json(), store.read('thread', 'chat'))
      assert.equal(store.read('thread', 'chat')?.running, true)
    } finally {
      release.resolve()
    }
    assert.equal(await terminal.promise, 'run.completed')
    const recovered = await call('/api/threads/chat', cookie)
    assert.deepEqual(await recovered.json(), store.read('thread', 'chat'))
    assert.equal(store.read('thread', 'chat')?.turns[0]?.reply, 'before after')
    assert.equal(calls.length, 1)
  },
)

test('six failed attempts invalidate a code and unpair-all removes outstanding codes and sessions', async (t) => {
  const { sessions, post, pair, call } = await fixture(t)
  const first = await pair()
  const second = await pair()
  const exhausted = sessions.issue()
  for (let attempt = 0; attempt < 6; attempt++) {
    assert.equal((await post('/api/session', '', { code: 'wrong' })).status, 401)
  }
  assert.equal((await post('/api/session', '', { code: exhausted })).status, 401)
  const unused = sessions.issue()
  sessions.revokeAll()
  assert.equal((await post('/api/session', '', { code: unused })).status, 401)
  assert.equal((await call('/api/state', first.cookie)).status, 401)
  assert.equal((await call('/api/state', second.cookie)).status, 401)
})

test('one agent owns a directory, while pairing remains available from a separate connection', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'piteser-runtime-'))
  const active = new Store(folder)
  const other = new Store(folder)
  t.after(async () => {
    other.close()
    await rm(folder, { recursive: true, force: true })
  })
  active.acquireRuntime()
  assert.throws(() => other.acquireRuntime(), /already running/)
  const code = new Sessions(other).issue()
  assert.match(new Sessions(active).pair(code, false), /^piteser=/)
  active.close()
  assert.doesNotThrow(() => other.acquireRuntime())
})

test('only a paired client can fetch a discussion and its nested comments', async (t) => {
  const { call, post, pair, store } = await fixture(t)
  const { cookie } = await pair()
  const id = 'board-post'
  const path = '/api/discussions/' + id
  assert.equal((await call(path, cookie)).status, 404)
  const dispatch = async (requestId: string, command: unknown) => {
    const response = await post('/api/commands', cookie, { requestId, command })
    assert.equal(response.status, 200)
  }
  await dispatch('post', {
    type: 'discussion.create',
    id,
    title: 'Garden plan',
    body: 'Where should we start?',
  })
  await dispatch('reply', { type: 'discussion.comment', id, body: 'Check access.' })
  const parentId = store.read('discussion', id)!.comments[0]!.id
  await dispatch('follow-up', {
    type: 'discussion.comment',
    id,
    body: 'Start with the gate.',
    parentId,
  })
  assert.equal((await call(path)).status, 401)
  const details = await call(path, cookie)
  assert.equal(details.status, 200)
  assert.equal(details.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await details.json(), store.read('discussion', id))
  const state = await (await call('/api/state', cookie)).text()
  assert.match(state, /Garden plan/)
  assert.doesNotMatch(state, /Start with the gate/)
  await dispatch('delete', { type: 'discussion.delete', id })
  assert.equal((await call(path, cookie)).status, 404)
})

test('paired devices share final reply marks, stale views never clear newer answers, and search stays private', async (t) => {
  const { call, post, pair, agent, calls, store } = await fixture(t, async function* ({ prompt }) {
    if (prompt.startsWith('Approve'))
      yield '{"piteser":{"kind":"task","title":"Ineligible payload"}}'
    else yield 'Reply with Café and สวัสดี [100%].'
  })
  const phone = (await pair()).cookie
  const desktop = (await pair()).cookie
  const state = async (cookie: string) =>
    (await call('/api/state', cookie)).json() as Promise<Workspace>
  const path = '/api/history/search'
  assert.equal((await post(path, '', { query: 'private' })).status, 401)
  for (const input of [
    { query: ' ' },
    { query: 'x'.repeat(121) },
    { query: 'a', source: 'telegram' },
  ])
    assert.equal((await post(path, phone, input)).status, 400)
  const run = (
    runId: string,
    prompt: string,
    source: 'web' | 'slack' | 'telegram' = 'web',
    threadId = 'private',
  ) => agent.run({ provider: 'cod', model: 'test', threadId, prompt, runId }, source, ignore)
  await run('one', 'First needle')
  const unread = (await state(phone)).unread!
  assert.deepEqual(unread, [
    { kind: 'thread', id: 'private', revision: store.revision, entryId: 'one', failed: false },
  ])
  await agent.dispatch('renamed', { type: 'thread.rename', id: 'private', title: 'Renamed' }, 'web')
  await agent.dispatch('pin', { type: 'thread.pin', id: 'private', pinned: true }, 'web')
  assert.deepEqual((await state(desktop)).unread, unread)
  const seen = (revision: number) => ({
    type: 'result.seen' as const,
    kind: 'thread' as const,
    id: 'private',
    revision,
  })
  await assert.rejects(agent.dispatch('channel', seen(unread[0]!.revision), 'telegram'), {
    status: 403,
  })
  await run('two', 'Second needle')
  const latest = (await state(desktop)).unread![0]!
  assert.equal(latest.entryId, 'two')
  await post('/api/commands', phone, { requestId: 'stale', command: seen(unread[0]!.revision) })
  assert.deepEqual((await state(desktop)).unread, [latest])
  await run('proposal', 'Approve needle')
  await run('slack', 'Slack needle', 'slack', 'channel')
  await run('tg', 'Telegram needle', 'telegram', 'bot')
  assert.deepEqual((await state(phone)).unread, [latest])
  const count = calls.length
  assert.equal(
    (await post('/api/commands', desktop, { requestId: 'seen', command: seen(latest.revision) }))
      .status,
    200,
  )
  assert.deepEqual((await state(phone)).unread, [])
  assert.equal((await state(phone)).approvals[0]?.status, 'pending')
  const before = store.revision
  for (const query of ['NEEDLE', 'CAFÉ', 'สวัสดี', '[100%]']) {
    const response = await post(path, phone, { query })
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const result = (await response.json()) as HistoryPage
    assert.deepEqual(result.hits.map((hit) => hit.turnId).sort(), ['one', 'two'])
    assert.doesNotMatch(JSON.stringify(result), /Approve|payload|Slack|Telegram/)
    assert.equal(result.hits[0]!.side, query === 'NEEDLE' ? 'prompt' : 'reply')
  }
  assert.equal(calls.length, count)
  assert.equal(store.revision, before)
  await agent.dispatch('erase', { type: 'thread.delete', id: 'private' }, 'web')
  assert.deepEqual(await (await post(path, phone, { query: 'needle' })).json(), { hits: [] })
  assert.doesNotMatch(
    JSON.stringify(store.db.prepare('SELECT * FROM events').all()),
    /needle|CAFÉ/i,
  )
})

test('rechecking the device that queued a follow-up holds it on logout, even when another device started the run', async (t) => {
  const gate = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const { agent, calls, pair, post, call } = await fixture(t, async function* () {
    started.resolve()
    await gate.promise
    yield 'Done'
  })
  const phone = await pair()
  const tablet = await pair()
  const running = post('/api/agent', phone.cookie, input('previous'))
  await started.promise
  try {
    const response = await post('/api/commands', tablet.cookie, {
      requestId: 'queued',
      command: { type: 'followUp.queue', id: 'chat', after: 'previous', prompt: 'Next' },
    })
    assert.equal(response.status, 200)
    assert.equal((await call('/api/session', tablet.cookie, 'DELETE')).status, 200)
  } finally {
    gate.resolve()
  }
  await (await running).text()
  assert.equal(agent.snapshot().followUps![0]!.held, 'permission')
  assert.equal(calls.length, 1)
})
