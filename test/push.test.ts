import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Agent, AgentError, Store, type DomainEvent } from '@piteser/agent'
import { generateRequestDetails, generateVAPIDKeys, WebPushError } from 'web-push'
import { Notifications } from '../apps/bot/src/push.ts'
import { Sessions } from '../apps/bot/src/http/sessions.ts'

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

test('chat alerts are generic, with one alert per proposal', async (t) => {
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

test(
  'a full board exchange alerts subscribed devices once; interruptions and failures stay silent',
  { timeout: 5000 },
  async (t) => {
    const store = new Store(':memory:')
    const sessions = new Sessions(store)
    const pair = () => sessions.current(sessions.pair(sessions.issue(), false), false)!
    const sent: { endpoint: string; payload: unknown; topic: string | undefined }[] = []
    const agent = new Agent(
      store,
      {
        providers: () => [
          { id: 'cod', label: 'Test', available: true, models: ['local'], defaultModel: 'local' },
        ],
        async *generate({ discussion }) {
          if (discussion?.name === 'Fail') throw new Error('synthetic error')
          yield 'Private comment'
        },
      },
      { connections: [], lookup: async () => assert.fail('Unexpected lookup') },
    )
    const push = new Notifications(store, undefined, async (target, payload, options) => {
      sent.push({ endpoint: target.endpoint, payload: JSON.parse(payload), topic: options.topic })
    })
    t.after(async () => {
      await push.close()
      await agent.close()
    })
    const id = 'private-post'
    const participants = ['A', 'B', 'C'].map((name) => ({
      name,
      role: 'Private role',
      model: 'local',
      provider: 'cod' as const,
    }))
    const start = { type: 'discussion.start', id, participants, rounds: 2 } as const
    const wait = (type: DomainEvent['type']) => {
      const event = Promise.withResolvers<void>()
      const detach = store.subscribe((notice) => {
        if (notice.type === type) {
          detach()
          event.resolve()
        }
      })
      return event.promise
    }
    await agent.dispatch(
      'post',
      { type: 'discussion.create', id, title: 'Private title', body: 'Private body' },
      'web',
    )
    const first = wait('discussion.completed')
    await agent.dispatch('first', start, 'web')
    await first
    assert.equal(sent.length, 0)
    const phone = pair()
    push.subscribe(phone, device())
    push.subscribe(pair(), device(google))
    const done = wait('discussion.completed')
    await agent.dispatch('full', start, 'web')
    await done
    assert.equal(store.read('discussion', id)?.run?.completed, 6)
    const expected = {
      title: 'Piteser',
      body: 'A discussion is complete.',
      url: '/#board',
      tag: 'piteser-board',
    }
    assert.deepEqual(sent.map((item) => item.endpoint).sort(), [apple, google].sort())
    for (const item of sent) {
      assert.deepEqual(item.payload, expected)
      assert.equal(item.topic, 'piteser-board')
    }
    push.unsubscribe(phone)
    const cancelled = wait('discussion.cancelled')
    await Promise.all([
      agent.dispatch('again', start, 'web'),
      agent.dispatch('stop', { type: 'discussion.stop', id }, 'web'),
    ])
    await cancelled
    const failed = wait('discussion.failed')
    await agent.dispatch(
      'fail',
      { ...start, participants: [{ ...participants[0]!, name: 'Fail' }] },
      'web',
    )
    await failed
    assert.equal(sent.length, 2)
    const next = wait('discussion.completed')
    await agent.dispatch('retry', start, 'web')
    await next
    assert.deepEqual(sent.slice(2), [
      { endpoint: google, payload: expected, topic: 'piteser-board' },
    ])
  },
)

test('a Slack review sends one generic alert and a successful automatic check stays quiet', async (t) => {
  const sent: unknown[] = []
  const { store, push } = setup(t, async (_, payload) => {
    sent.push(JSON.parse(payload))
  })
  push.subscribe('phone', device())
  const agent = new Agent(
    store,
    { providers: () => [], generate: () => assert.fail() },
    { connections: [], lookup: () => assert.fail() },
  )
  const identity = { teamId: 'TONE', appId: 'AONE' }
  agent.slackInbox.bind({ ...identity, ownerId: 'UOWNER', send: async () => 'sent' })
  const message = {
    ...identity,
    channelId: 'CSECRET',
    sender: 'human' as const,
    senderId: 'UMAYA',
    threadTs: '1.000001',
    messageTs: '1.000001',
    text: 'Private details',
    eventId: 'Ev1',
  }
  await agent.slackInbox.receive(message)
  await agent.dispatch(
    'allow',
    { type: 'slack.allow', id: agent.snapshot().slackRequests![0]!.id },
    'web',
    'phone',
  )
  await agent.slackInbox.receive({
    ...message,
    eventId: 'Ev2',
    messageTs: Math.ceil(Date.now() / 1000 + 1) + '.000002',
    text: 'ping',
  })
  await push.close()
  assert.deepEqual(sent, [
    {
      title: 'Piteser',
      body: 'A Slack request needs review.',
      tag: 'piteser-mention',
      url: '/#brief',
    },
  ])
})
