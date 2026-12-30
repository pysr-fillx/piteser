import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Agent, Store } from '@piteser/agent'
import { brief, inboxKey, inboxTarget, type Command, type Workspace } from '@piteser/core'

const providers = () => [
  { id: 'cod' as const, label: 'Local', available: true, models: ['local'], defaultModel: 'local' },
]

function target(state: Workspace) {
  const { decisions, snoozed, records } = brief(state)
  const item = decisions[0] ?? snoozed[0]!
  return inboxTarget(item, records.get(inboxKey(item)))
}

test('snooze is paired, reversible, versioned and wakes without a server revision', async (t) => {
  const agent = new Agent(
    new Store(':memory:'),
    { providers, generate: () => assert.fail() },
    { connections: [], lookup: () => assert.fail() },
  )
  t.after(() => agent.close())
  const paired = (cmd: Command) => agent.dispatch(crypto.randomUUID(), cmd, 'web', 'phone')
  await paired({ type: 'lookup.request', service: 'github', query: 'Secret query' })
  const until = Date.now() + 60_000
  const cmd = { type: 'inbox.snooze', ...target(agent.snapshot()), until } as const
  await assert.rejects(agent.dispatch('no', cmd, 'web'), { status: 403 })
  await assert.rejects(agent.dispatch('no', cmd, 'slack', 'phone'), { status: 403 })
  await assert.rejects(paired({ ...cmd, until: Date.now() - 1 }), { status: 400 })
  await paired(cmd)
  const state = agent.snapshot()
  assert.equal(brief(state, until - 1).decisions.length, 0)
  assert.equal(brief(state, until - 1).nextWake, until)
  assert.equal(brief(state, until).decisions.length, 1)
  assert.equal(brief(state, until).snoozed.length, 0)
  assert.doesNotMatch(JSON.stringify(state.inbox), /Secret query/)
  const restore = { ...target(state), type: 'inbox.restore' } as const
  await paired(restore)
  assert.equal(brief(agent.snapshot()).decisions.length, 1)
  await assert.rejects(paired(cmd), { status: 409 })
  await paired({ ...cmd, ...target(agent.snapshot()) })
  await assert.rejects(paired(restore), { status: 409 })
  await paired({ type: 'approval.decide', id: cmd.id, approve: false })
  assert.equal(brief(agent.snapshot()).snoozed.length, 0)
  assert.equal(agent.snapshot().approvals[0]?.decidedVia, 'web')
  assert.ok(agent.snapshot().approvals[0]?.finishedAt)
})

test('an acknowledged investigation stays in progress and every new result needs its own review', async (t) => {
  const gate = Promise.withResolvers<void>()
  let failed = false
  let sends = 0
  const store = new Store(':memory:')
  const agent = new Agent(
    store,
    {
      providers,
      async *generate(input) {
        if (input.slackDecision) {
          yield JSON.stringify({ intent: 'investigate' })
          return
        }
        await gate.promise
        if (failed) throw new Error('synthetic failure')
        yield 'Private report'
      },
    },
    { connections: [], lookup: () => assert.fail() },
    { slack: true, telegram: false },
  )
  t.after(() => agent.close())
  const paired = (cmd: Command) => agent.dispatch(crypto.randomUUID(), cmd, 'web', 'phone')
  agent.slackInbox.bind(
    {
      teamId: 'TT',
      appId: 'AA',
      ownerId: 'UOWNER',
      async send() {
        sends++
        return 'sent'
      },
    },
    true,
    true,
  )
  await paired({
    type: 'slack.workspace',
    enabled: true,
    expected: agent.snapshot().slackWorkspaceVersion!,
  })
  const ts = String(Math.ceil(Date.now() / 1000) + 1) + '.123456'
  await agent.slackInbox.receive({
    teamId: 'TT',
    appId: 'AA',
    channelId: 'CTEAM',
    senderId: 'BATLAS',
    sender: 'bot',
    eventId: 'Ev1',
    messageTs: ts,
    threadTs: ts,
    text: 'Please investigate the failing analytics job.',
  })
  await t.waitFor(() => assert.equal(agent.snapshot().slackRequests?.[0]?.status, 'sent'))
  assert.equal(brief(agent.snapshot()).following.length, 1)
  assert.equal(brief(agent.snapshot()).handled.length, 0)
  gate.resolve()
  await t.waitFor(() =>
    assert.equal(agent.snapshot().discussions[0]?.assignment?.status, 'completed'),
  )
  const state = agent.snapshot()
  assert.equal(brief(state).decisions.length, 1)
  assert.doesNotMatch(JSON.stringify(state.discussions), /Private report|participants|specialists/)
  const post = store.read('discussion', state.discussions[0]!.id)!
  const review = {
    type: 'inbox.review',
    ...target(state),
    kind: 'mention',
    runId: post.run!.id,
  } as const
  await assert.rejects(paired({ ...review, runId: 'wrong' }), { status: 409 })
  await paired({
    type: 'discussion.start',
    id: post.id,
    participants: [
      { name: 'Guest', role: 'Give a second opinion', provider: 'cod', model: 'local' },
    ],
  })
  await t.waitFor(() => assert.equal(agent.snapshot().discussions[0]?.running, false))
  const later = store.read('discussion', post.id)!
  assert.notEqual(later.run?.id, review.runId)
  assert.equal(later.assignment?.id, review.runId)
  assert.deepEqual(agent.snapshot().discussions[0]?.assignment, state.discussions[0]?.assignment)
  assert.equal(brief(agent.snapshot()).decisions.length, 1)
  await paired(review)
  assert.equal(brief(agent.snapshot()).handled.length, 1)
  await assert.rejects(paired(review), { status: 409 })
  failed = true
  await paired({ type: 'discussion.delegate', id: post.id, ...post.run!.delegation! })
  await t.waitFor(() => assert.equal(agent.snapshot().discussions[0]?.assignment?.status, 'failed'))
  assert.equal(brief(agent.snapshot()).decisions.length, 1)
  await assert.rejects(paired(review), { status: 409 })
  const after = agent.snapshot()
  await paired({
    type: 'inbox.review',
    ...target(after),
    kind: 'mention',
    runId: after.discussions[0]!.assignment!.id,
  })
  assert.equal(brief(agent.snapshot()).handled.length, 1)
  assert.equal(sends, 1)
})

test('an interrupted search stays failed and only a fresh approval can execute a replacement', async (t) => {
  const store = new Store(':memory:')
  store.commit('seed', {
    type: 'approval.accepted',
    approval: {
      action: { kind: 'search', service: 'github', query: 'project' },
      project: 'cashmine',
      threadId: 'project-room',
      source: 'web',
      createdAt: 1,
      id: 'a',
      status: 'running',
    },
  })
  let calls = 0
  const agent = new Agent(
    store,
    { providers, generate: () => assert.fail() },
    {
      connections: [],
      lookup: async () => {
        calls++
        return []
      },
    },
  )
  t.after(() => agent.close())
  const paired = (cmd: Command) => agent.dispatch(crypto.randomUUID(), cmd, 'web', 'phone')
  const initial = agent.snapshot()
  assert.equal(brief(initial).decisions[0]?.value.id, 'a')
  const retry = {
    type: 'inbox.search',
    ...target(initial),
    kind: 'approval',
    resolution: 'request',
  } as const
  await paired(retry)
  await assert.rejects(paired(retry), { status: 409 })
  assert.equal(calls, 0)
  const pending = agent.snapshot()
  assert.equal(brief(pending).decisions.length, 1)
  assert.equal(store.read('approval', 'a')?.status, 'failed')
  const id = pending.inbox![0]!.replacementId!
  assert.equal(store.read('approval', id)?.project, 'cashmine')
  assert.equal(store.read('approval', id)?.threadId, 'project-room')
  await assert.rejects(
    agent.dispatch('channel', { type: 'approval.decide', id, approve: true }, 'slack'),
    { status: 403 },
  )
  assert.equal(calls, 0)
  await paired({ type: 'approval.decide', id, approve: true })
  assert.equal(calls, 1)
  const receipt = store.read('approval', id)!
  assert.equal(receipt.status, 'completed')
  assert.equal(receipt.decidedVia, 'web')
  assert.ok(receipt.finishedAt! >= receipt.decidedAt!)
  assert.deepEqual(
    brief(agent.snapshot()).handled.map((item) => item.value.id),
    [id],
  )
})
