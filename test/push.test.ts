import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { AgentError, Store, type DomainEvent } from '@piteser/agent'
import { generateRequestDetails, generateVAPIDKeys, WebPushError } from 'web-push'
import { Notifications } from '../apps/bot/src/push.ts'

const apple = 'https://web.push.apple.com/QP-Test_1'
const google = 'https://fcm.googleapis.com/fcm/send/example:test'
const firefox = 'https://updates.push.services.mozilla.com/wpush/v2/example'

function device(endpoint = apple) {
  return {
    endpoint,
    expirationTime: null,
    keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') },
  }
}

function setup(
  t: TestContext,
  send: NonNullable<ConstructorParameters<typeof Notifications>[2]>,
  dir = ':memory:',
) {
  const store = new Store(dir)
  store.db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, expires INTEGER NOT NULL) STRICT')
  for (const id of ['phone', 'laptop']) {
    store.db.prepare('INSERT INTO sessions VALUES (?, ?)').run(id, Date.now() + 60_000)
  }
  const push = new Notifications(store, undefined, send)
  t.after(async () => {
    await push.close()
    store.close()
  })
  return { store, push }
}

const pending: DomainEvent = {
  type: 'approval.requested',
  approval: {
    id: 'approval-1',
    createdAt: 1,
    source: 'slack',
    status: 'pending',
    action: { kind: 'memory', text: 'Private memory' },
  },
}

function completed(proposal = false): DomainEvent {
  return {
    type: 'run.completed',
    thread: {
      id: 'private-thread',
      title: 'Private title',
      source: 'web',
      running: false,
      updatedAt: 1,
      turns: [
        {
          id: 'private-turn',
          createdAt: 1,
          provider: 'cod',
          model: 'model',
          status: 'completed',
          prompt: 'Private prompt',
          reply: 'Private reply',
          ...(proposal ? { approvalId: 'approval-1' } : {}),
        },
      ],
    },
  }
}

test('push is opt-in and scoped to a paired session, including test notifications and logout', async (t) => {
  const sent: string[] = []
  const { store, push } = setup(t, async (to, payload) => {
    sent.push(to.endpoint, payload)
  })
  store.commit(null, pending)
  assert.equal(await push.test('phone'), false)
  const phone = device()
  push.subscribe('phone', phone)
  push.subscribe('phone', phone)
  push.subscribe('laptop', device(google))
  assert.deepEqual(sent, [])
  assert.equal(await push.test('phone'), true)
  assert.equal(sent[0], apple)
  assert.deepEqual(JSON.parse(sent[1]!), {
    title: 'Piteser',
    body: 'Notifications are on.',
    url: '/',
    tag: 'piteser-test',
  })
  push.unsubscribe('laptop')
  assert.equal(push.isSubscribed('laptop'), false)
  assert.equal(push.isSubscribed('phone'), true)
  store.db.exec("DELETE FROM sessions WHERE id = 'phone'")
  assert.equal(push.isSubscribed('phone'), false)
  assert.throws(() => push.subscribe('phone', phone), { status: 401 })
  store.commit(null, completed())
  assert.equal(sent.length, 2)
})

test('only generic approval and reply alerts leave the agent, with one alert per proposal', async (t) => {
  const sent: unknown[] = []
  const { store, push } = setup(t, async (_, payload) => {
    sent.push(JSON.parse(payload))
  })
  push.subscribe('phone', device())
  store.commit(null, {
    type: 'task.created',
    task: { id: '1', title: 'Private task', done: false, createdAt: 1 },
  })
  store.commit(null, completed())
  store.commit(null, completed(true), pending)
  await push.close()
  store.commit(null, pending)
  assert.deepEqual(sent, [
    { title: 'Piteser', body: 'A reply is ready.', url: '/', tag: 'piteser-reply' },
    { title: 'Piteser', body: 'A request needs your approval.', url: '/', tag: 'piteser-approval' },
  ])
})

test('subscription validation accepts only browser push services, valid keys and future expiry', async (t) => {
  const { push } = setup(t, async () => {})
  const valid = device()
  for (const endpoint of [
    'http://web.push.apple.com/test',
    'https://other.example/test',
    'https://127.0.0.1/test',
    'https://web.push.apple.com.example/test',
    'https://user@web.push.apple.com/test',
    'https://web.push.apple.com:9999/test',
    apple + '?redirect=1',
    apple + '#anchor',
    'https://fcm.googleapis.com/other',
    'https://updates.push.services.mozilla.com/',
  ]) {
    assert.throws(() => push.subscribe('phone', { ...valid, endpoint }), { status: 400 })
  }
  for (const invalid of [
    null,
    {},
    { ...valid, extra: true },
    { ...valid, expirationTime: Date.now() - 1 },
    { ...valid, keys: { ...valid.keys, auth: 'invalid' } },
    { ...valid, keys: { ...valid.keys, p256dh: Buffer.alloc(65).toString('base64url') } },
  ]) {
    assert.throws(() => push.subscribe('phone', invalid), { status: 400 })
  }
  assert.equal(push.isSubscribed('phone'), false)
  for (const endpoint of [apple, google, firefox]) {
    push.subscribe('phone', { ...valid, endpoint })
    assert.equal(await push.test('phone'), true)
  }
})

test('expired browser subscriptions and sessions are discarded before broadcasting', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const sent: string[] = []
  const { store, push } = setup(t, async (to) => {
    sent.push(to.endpoint)
  })
  push.subscribe('phone', { ...device(), expirationTime: Date.now() + 100 })
  push.subscribe('laptop', device(firefox))
  t.mock.timers.tick(101)
  store.commit(null, pending)
  t.mock.timers.tick(60_000)
  store.commit(null, pending)
  await push.close()
  assert.deepEqual(sent, [firefox])
  assert.equal(push.isSubscribed('phone'), false)
  assert.equal(push.isSubscribed('laptop'), false)
})

test('VAPID identity and subscriptions survive restart and produce an encrypted request offline', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'piteser-push-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { store, push } = setup(t, async () => {}, dir)
  push.subscribe('phone', device())
  await push.close()
  const next = new Store(dir)
  const restored = new Notifications(
    next,
    'mailto:owner@example.org',
    async (to, payload, options) => {
      const request = generateRequestDetails(to, payload, options)
      assert.equal(request.endpoint, apple)
      assert.match(request.headers.Authorization!, /^vapid /)
      assert.equal(request.headers['Content-Encoding'], 'aes128gcm')
      assert.equal(request.body.includes(payload), false)
      assert.equal(options.vapidDetails?.subject, 'mailto:owner@example.org')
    },
  )
  try {
    assert.equal(restored.publicKey, push.publicKey)
    assert.equal(await restored.test('phone'), true)
    assert.equal(store.revision, 0)
  } finally {
    await restored.close()
    next.close()
  }
})

test('permanent rejections remove only the affected subscription and transient errors stay private', async (t) => {
  let status = 503
  const { store, push } = setup(t, async (to) => {
    if (to.endpoint === apple)
      throw new WebPushError('Private response', status, {}, 'secret', apple)
  })
  push.subscribe('laptop', device(google))
  push.subscribe('phone', device())
  await assert.rejects(
    push.test('phone'),
    (error: unknown) =>
      error instanceof AgentError && error.status === 502 && !error.message.includes('Private'),
  )
  assert.equal(push.isSubscribed('phone'), true)
  store.commit(null, pending)
  for (status of [404, 410]) {
    push.subscribe('phone', device())
    assert.equal(await push.test('phone'), false)
    assert.equal(push.isSubscribed('phone'), false)
    assert.equal(push.isSubscribed('laptop'), true)
  }
  assert.equal(store.revision, 1)
})

test('shutdown drains in-flight work and a late rejection cannot remove a renewed subscription', async (t) => {
  const delivery = Promise.withResolvers<void>()
  const { store, push } = setup(t, () => delivery.promise)
  const browser = device()
  push.subscribe('phone', browser)
  store.commit(null, pending)
  push.subscribe('laptop', browser)
  assert.equal(push.isSubscribed('phone'), false)
  let closed = false
  const closing = push.close().then(() => {
    closed = true
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(closed, false)
  delivery.reject(new WebPushError('Gone', 410, {}, '', apple))
  await closing
  assert.equal(push.isSubscribed('laptop'), true)
})
