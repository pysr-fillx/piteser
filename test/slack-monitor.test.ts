import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { Agent, Store } from '@piteser/agent'
import { command, type SlackHistory, type SlackMention } from '@piteser/core'

const start = 1_798_000_000_000
const account = { teamId: 'TWORK', ownerId: 'UOWNER', appId: 'AAPP' }
const first = { id: 'CFIRST', name: 'first' }
const second = { id: 'GSECOND', name: 'second' }

function message(ms: number, channelId = first.id): SlackMention {
  return {
    teamId: account.teamId,
    appId: account.appId,
    sender: 'bot',
    senderId: 'BOTHER',
    channelId,
    threadTs: '1797999990.000000',
    messageTs: (ms / 1000).toFixed(6),
    eventId: 'history:' + channelId + ':' + ms,
    text: '<@UOWNER> Could Piteser check the project?',
    observed: 'owner',
    reviewOnly: true,
    researchOnly: true,
  }
}

function clock(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  return async (ms: number) => {
    t.mock.timers.tick(ms)
    await tick()
  }
}

function setup(
  t: TestContext,
  api: Partial<SlackHistory<AbortSignal>>,
  directory = ':memory:',
  ownerId = account.ownerId,
) {
  const store = new Store(directory)
  const agent = new Agent(
    store,
    {
      providers: () => [],
      async *generate() {
        yield assert.fail('Unexpected model call')
      },
    },
    { connections: [], lookup: () => assert.fail('Unexpected lookup') },
    { slack: true, telegram: false },
  )
  const identity = { ...account, ownerId }
  const sends: string[] = []
  agent.slackInbox.bind({
    ...identity,
    async send(channel) {
      sends.push(channel)
      return 'sent'
    },
  })
  agent.attachSlackHistory(identity, {
    channels: async () => [first],
    scan: async () => [],
    replay: async () => undefined,
    ...api,
  })
  let closed = false
  const close = async () => {
    if (!closed) await agent.close()
    closed = true
  }
  t.after(close)
  const state = () => agent.snapshot().slackMonitoring!
  const requests = () => agent.snapshot().slackRequests!
  const toggle = (enabled: boolean, expected = state().expected) =>
    agent.dispatch(
      crypto.randomUUID(),
      { type: 'slack.monitor', enabled, expected },
      'web',
      'paired',
    )
  return { agent, store, sends, close, state, requests, toggle }
}

test('history is opt-in and the paired grant is scoped to the installation and owner', async (t) => {
  const advance = clock(t)
  const directory = mkdtempSync(join(tmpdir(), 'piteser-monitor-'))
  t.after(() => rmSync(directory, { force: true, recursive: true }))
  const api: Partial<SlackHistory<AbortSignal>> = { channels: async () => [first, second] }
  const a = setup(t, api, directory)
  assert.equal(a.state().enabled, false)
  await advance(1000)
  assert.equal(a.state().checkedAt, undefined)
  const expected = a.state().expected
  const cmd = { type: 'slack.monitor', enabled: true, expected } as const
  await assert.rejects(a.agent.dispatch('test', cmd, 'slack', 'paired'), { status: 403 })
  await assert.rejects(a.agent.dispatch('test', cmd, 'web'), { status: 403 })
  await a.toggle(true)
  await advance(0)
  assert.equal(a.state().channels, 2)
  await assert.rejects(a.toggle(false, expected), { status: 409 })
  await a.close()
  const b = setup(t, api, directory, 'USOMEONE')
  assert.equal(b.state().enabled, false)
  await b.close()
  const c = setup(t, api, directory)
  assert.equal(c.state().enabled, true)
  await c.toggle(false)
  assert.equal(c.state().channels, 0)
  await c.close()
})

test('restart catches missed replies using persisted channel checkpoints, without duplicating live mentions', async (t) => {
  const advance = clock(t)
  const directory = mkdtempSync(join(tmpdir(), 'piteser-monitor-'))
  t.after(() => rmSync(directory, { force: true, recursive: true }))
  const windows: Parameters<SlackHistory<AbortSignal>['scan']>[1][] = []
  const live = message(start + 1000)
  const earlier = message(start - 2000)
  const api: Partial<SlackHistory<AbortSignal>> = {
    scan: async (_, window) => {
      windows.push(window)
      return [earlier, live, message(start + 55_000), message(start + 180_000)]
        .filter(
          (m) =>
            Number(m.messageTs) * 1000 >= window.since &&
            Number(m.messageTs) * 1000 <= window.until,
        )
        .map((m) => ({ ...m, recovered: window.recovered }))
    },
  }
  const a = setup(t, api, directory)
  await a.toggle(true)
  await advance(0)
  await a.agent.slackInbox.receive({ ...live, observed: undefined, eventId: 'live' })
  await advance(90_000)
  assert.equal(windows[0]?.since, start)
  assert.equal(windows[0]?.until, start + 60_000)
  assert.deepEqual(windows[0]?.threads, [live.threadTs])
  assert.equal(a.requests().length, 2)
  await a.close()
  await advance(400_000)
  const b = setup(t, api, directory)
  await advance(0)
  assert.equal(windows[1]?.since, start + 45_000)
  assert.equal(windows[1]?.recovered, true)
  assert.equal(b.requests().length, 3)
  assert.equal(b.requests().filter((r) => r.recovered).length, 1)
  assert.equal(b.requests().find((r) => r.messageTs === live.messageTs)?.observed, undefined)
  assert.deepEqual(b.sends, [])
  await b.close()
})

test('partial failures preserve the affected channel, respect Retry-After and strip provider errors', async (t) => {
  const advance = clock(t)
  const starts: [string, number][] = []
  let blocked = true
  const a = setup(t, {
    channels: async () => [first, second],
    async scan(id, window) {
      starts.push([id, window.since])
      if (id === second.id && blocked)
        throw Object.assign(new Error('private provider detail'), {
          code: 'rate_limited',
          retryAfterMs: 180_000,
        })
      return [message(window.until - 1, id)]
    },
  })
  await a.toggle(true)
  await advance(0)
  await advance(90_000)
  assert.equal(a.requests().length, 1)
  assert.match(a.state().error!, /rate limiting/)
  assert.doesNotMatch(JSON.stringify(a.state()), /private provider detail/)
  blocked = false
  await advance(179_999)
  assert.equal(starts.length, 2)
  await advance(1)
  assert.deepEqual(starts.slice(2), [
    [second.id, start],
    [first.id, start + 45_000],
  ])
  assert.equal(a.state().error, undefined)
  assert.equal(a.requests().length, 3)
})

test('an overflowing window shrinks without dropping messages or blocking other channels', async (t) => {
  const advance = clock(t)
  const windows: [number, number][] = []
  const a = setup(t, {
    channels: async () => [first, second],
    async scan(id, { since, until }) {
      if (id === second.id) return since <= start + 1000 ? [message(start + 1000, id)] : []
      windows.push([since - start, until - start])
      if (until - since > 50_000) throw Object.assign(new Error(), { code: 'overflow' })
      return [25_000, 55_000, 75_000]
        .map((delta) => start + delta)
        .filter((ms) => ms >= since && ms <= until)
        .map((ms) => message(ms))
    },
  })
  await a.toggle(true)
  await advance(0)
  await advance(90_000)
  assert.match(a.state().error!, /incomplete history/)
  assert.deepEqual(
    a.requests().map((r) => r.channelId),
    [second.id],
  )
  for (let i = 0; i < 3; i++) await advance(10_000)
  assert.deepEqual(windows, [
    [0, 60_000],
    [0, 30_000],
    [22_500, 60_000],
    [52_500, 90_000],
  ])
  assert.equal(a.state().error, undefined)
  assert.equal(a.requests().length, 4)
})

test('revoking approval cancels an in-flight read and a regrant cannot inherit its results', async (t) => {
  const advance = clock(t)
  const gate = Promise.withResolvers<SlackMention[]>()
  let processing: AbortSignal | undefined
  const a = setup(t, {
    scan: async (_id, _window, signal) => {
      processing = signal
      return gate.promise
    },
  })
  await a.toggle(true)
  await advance(0)
  await advance(90_000)
  assert.ok(processing)
  await a.toggle(false)
  assert.equal(processing.aborted, true)
  await a.toggle(true)
  gate.resolve([message(start + 20_000)])
  await advance(0)
  assert.equal(a.requests().length, 0)
  assert.equal(a.state().checkedAt, start + 90_000)
})

test('exact recovery reads require consent, verify channel and thread, and leave one private review', async (t) => {
  const advance = clock(t)
  const item = message(start - 1000)
  const { channelId, threadTs, messageTs } = item
  let result: SlackMention | undefined = item
  const a = setup(t, { replay: async () => result })
  const cmd = () =>
    ({
      type: 'slack.recover',
      channelId,
      threadTs,
      messageTs,
      expected: a.state().expected,
    }) as const
  const recover = (id: string) => a.agent.dispatch(id, cmd(), 'web', 'session')
  assert.equal(command.safeParse({ ...cmd(), text: 'injected' }).success, false)
  await assert.rejects(recover('off'), { status: 409 })
  await a.toggle(true)
  await advance(0)
  await assert.rejects(a.agent.dispatch('telegram', cmd(), 'telegram', 'paired'), { status: 403 })
  for (const fake of [
    undefined,
    { ...item, appId: 'AUNRELATED' },
    { ...item, observed: undefined },
    { ...item, threadTs: '1.000001' },
    message(start, second.id),
  ]) {
    result = fake
    await assert.rejects(recover('wrong'), { status: 404 })
  }
  assert.equal(a.requests().length, 0)
  result = item
  await recover('accepted')
  await assert.rejects(recover('accepted'), { status: 409 })
  await recover('again')
  assert.equal(a.requests().length, 1)
  assert.equal(a.requests()[0]?.recovered, true)
  assert.equal(a.requests()[0]?.status, 'pending')
  assert.deepEqual(a.sends, [])
})
