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

function timed(t: TestContext, start = '2026-01-01T00:00:00Z', fail = false) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(start) })
  const sent: { endpoint: string; tag: string; payload: string }[] = []
  const sender = async (to: { endpoint: string }, payload: string) => {
    sent.push({ endpoint: to.endpoint, tag: JSON.parse(payload).tag, payload })
    if (fail) throw new Error('Private delivery result')
  }
  const { store, push } = setup(t, sender)
  store.db.prepare('UPDATE sessions SET expires=?').run(Date.now() + 30 * 86400000)
  return {
    store,
    push,
    sender,
    sent,
    move: (date: string) => t.mock.timers.setTime(Date.parse(date)),
  }
}
const morning = { timeZone: 'Asia/Bangkok', quiet: null, digestAt: '08:00' }

test('quiet hours mute only that paired device, across midnight, including review and test alerts', async (t) => {
  const { store, push, sent, move } = timed(t, '2026-01-01T14:59:00Z')
  const options = { ...morning, quiet: { start: '22:00', end: '07:00' } }
  for (const value of [
    { ...options, timeZone: 'Earth/Anywhere' },
    { ...options, timeZone: '+04:00' },
    { ...options, digestAt: '25:00' },
    { ...options, quiet: { start: '23:00', end: '23:00' } },
    { ...options, session: 'laptop' },
  ])
    assert.throws(() => push.preferences.set('phone', value), { status: 400 })
  push.preferences.set('phone', options)
  push.subscribe('phone', device())
  push.subscribe('laptop', device(google))
  assert.equal(await push.test('phone'), true)
  move('2026-01-01T15:00:00Z')
  store.commit(null, pending)
  push.subscribe('phone', device())
  await assert.rejects(push.test('phone'), { status: 409 })
  move('2026-01-01T23:59:00Z')
  store.commit(null, completed())
  move('2026-01-02T00:00:00Z')
  store.commit(null, pending)
  assert.deepEqual(
    sent.slice(0, 3).map((v) => v.endpoint),
    [apple, google, google],
  )
  assert.deepEqual(
    sent
      .slice(3)
      .map((v) => v.endpoint)
      .sort(),
    [apple, google].sort(),
  )
  assert.equal(push.preferences.get('laptop').settings, null)
  assert.equal(push.isSubscribed('phone'), true)
  push.preferences.set('phone', { ...morning, quiet: { start: '07:00', end: '08:00' } })
  await assert.rejects(push.test('phone'), { status: 409 })
  push.preferences.set('phone', morning)
  assert.equal(await push.test('phone'), true)
})

test('the digest is opt-in, claims a local date once, skips unchanged days and sends no content', async (t) => {
  const { store, push, sent, move } = timed(t)
  store.commit(null, pending)
  const saved = push.preferences.set('phone', morning)
  assert.equal(saved.nextAt, Date.parse('2026-01-01T01:00:00Z'))
  store.commit(null, completed(), pending)
  push.subscribe('phone', device())
  push.subscribe('laptop', device(google))
  move('2026-01-01T01:00:00Z')
  await Promise.all([push.checkDigests(), push.checkDigests()])
  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.endpoint, apple)
  assert.deepEqual(JSON.parse(sent[0]!.payload), {
    title: 'Piteser',
    body: 'Your morning digest is ready.',
    tag: 'piteser-digest',
    url: '/#inbox',
  })
  const checked = push.preferences.get('phone')
  assert.equal(checked.summary?.delivery, 'accepted')
  assert.deepEqual(checked.summary?.counts, { replies: 1, approvals: 1 })
  assert.doesNotMatch(JSON.stringify(checked), /private|apple|approval-1/i)
  assert.equal(push.preferences.get('laptop').summary, null)
  const edited = push.preferences.set('phone', { ...morning, digestAt: '09:00' })
  assert.equal(edited.nextAt, Date.parse('2026-01-02T02:00:00Z'))
  move('2026-01-02T02:00:00Z')
  await push.checkDigests()
  assert.equal(push.preferences.get('phone').last?.outcome, 'unchanged')
  assert.equal(push.preferences.get('phone').summary, null)
  assert.equal(sent.length, 1)
  const off = push.preferences.set('phone', { ...morning, digestAt: null })
  assert.equal(off.nextAt, null)
  assert.equal(off.last, null)
  assert.equal(push.isSubscribed('phone'), true)
  const enabled = push.preferences.set('phone', { ...morning, digestAt: '10:00' })
  assert.equal(enabled.nextAt, Date.parse('2026-01-03T03:00:00Z'))
  assert.equal(store.revision, 3)
})

test('missed days collapse after restart, waiting until local morning and honoring quiet hours', async (t) => {
  const { store, push, sender, sent, move } = timed(t)
  push.preferences.set('phone', { ...morning, quiet: { start: '21:00', end: '09:00' } })
  push.preferences.set('laptop', morning)
  store.commit(null, completed())
  push.subscribe('phone', device())
  await push.close()
  move('2026-01-05T00:00:00Z')
  const restored = new Notifications(store, undefined, sender)
  try {
    assert.equal(restored.preferences.get('phone').nextAt, Date.parse('2026-01-05T01:00:00Z'))
    assert.equal(restored.preferences.get('phone').last, null)
    move('2026-01-05T01:00:00Z')
    await restored.checkDigests()
    assert.equal(restored.preferences.get('phone').summary?.delivery, 'quiet')
    assert.equal(restored.preferences.get('laptop').summary?.delivery, 'app')
    assert.equal(sent.length, 0)
    store.commit(null, pending)
    move('2026-01-08T03:00:00Z')
    await restored.checkDigests()
    assert.deepEqual(restored.preferences.get('phone').summary?.counts, { approvals: 1 })
    assert.equal(sent.length, 1)
    assert.equal(sent[0]?.tag, 'piteser-digest')
  } finally {
    await restored.close()
  }
  const again = new Notifications(store, undefined, sender)
  await again.close()
  assert.equal(sent.length, 1)
  store.db.exec('DELETE FROM sessions')
  assert.equal(again.preferences.get('phone').settings, null)
  assert.throws(() => again.preferences.set('phone', morning), { status: 401 })
})

test('push failures leave the summary accessible and a failed local check preserves its cursor', async (t) => {
  const { store, push, move, sent } = timed(t, undefined, true)
  push.preferences.set('phone', morning)
  store.commit(null, completed())
  push.subscribe('phone', device())
  store.db.exec(`CREATE TRIGGER failed_check BEFORE UPDATE ON notification_preferences
    WHEN NEW.summary IS NOT NULL BEGIN SELECT RAISE(ABORT,'private failure'); END;`)
  move('2026-01-01T01:00:00Z')
  await push.checkDigests()
  assert.equal(push.preferences.get('phone').last?.outcome, 'failed')
  assert.equal(sent.length, 0)
  store.db.exec('DROP TRIGGER failed_check')
  move('2026-01-02T01:00:00Z')
  await push.checkDigests()
  const result = push.preferences.get('phone')
  assert.equal(result.summary?.delivery, 'failed')
  assert.equal(result.failedPushAt, Date.now())
  assert.deepEqual(result.summary?.counts, { replies: 1 })
  assert.doesNotMatch(JSON.stringify(result), /private/i)
  await push.checkDigests()
  assert.equal(sent.length, 1)
})

test('a DST fold has one morning check and a missing wall time waits for the next day', async (t) => {
  const { push, store, move } = timed(t, '2026-11-01T04:00:00Z')
  const zone = { ...morning, timeZone: 'America/New_York', digestAt: '01:30' }
  assert.equal(push.preferences.set('phone', zone).nextAt, Date.parse('2026-11-01T05:30:00Z'))
  move('2026-11-01T05:30:00Z')
  await push.checkDigests()
  store.commit(null, completed())
  move('2026-11-01T06:30:00Z')
  await push.checkDigests()
  assert.equal(push.preferences.get('phone').last?.outcome, 'unchanged')
  assert.equal(push.preferences.get('phone').nextAt, Date.parse('2026-11-02T06:30:00Z'))
  move('2026-03-08T06:00:00Z')
  assert.equal(
    push.preferences.set('laptop', { ...zone, digestAt: '02:30' }).nextAt,
    Date.parse('2026-03-09T06:30:00Z'),
  )
})

test('an interrupted push is visible after restart without repeating a claimed digest', async (t) => {
  const { push, store, sender, sent, move } = timed(t)
  push.preferences.set('phone', morning)
  push.preferences.set('laptop', morning)
  store.db.prepare('UPDATE sessions SET expires=? WHERE id=?').run(Date.now() + 60_000, 'laptop')
  const add = store.db.prepare('INSERT INTO events(type,entity,created) VALUES(?,?,?)')
  for (const kind of [
    'action.completed',
    'task.reported',
    'discussion.completed',
    'question.requested',
    'slack.review_requested',
    'slack.delivery_unknown',
    'task.failed',
    'result.seen',
    'schedule.checked',
  ]) {
    add.run(kind, 'private-task', Date.now())
  }
  push.subscribe('phone', device())
  move('2026-01-01T01:00:00Z')
  assert.deepEqual(push.preferences.prepare(Date.now()), ['phone'])
  assert.equal(push.preferences.get('laptop').last, null)
  assert.equal(push.preferences.get('phone').summary?.delivery, 'pending')
  await push.close()
  const restored = new Notifications(store, undefined, sender)
  try {
    const result = restored.preferences.get('phone')
    assert.equal(result.failedPushAt, Date.now())
    assert.equal(result.summary?.delivery, 'failed')
    assert.deepEqual(result.summary?.counts, {
      actions: 1,
      tasks: 1,
      board: 1,
      questions: 1,
      reviews: 1,
      failures: 2,
    })
    assert.doesNotMatch(JSON.stringify(result), /private-task/)
    assert.equal(sent.length, 0)
  } finally {
    await restored.close()
  }
})
