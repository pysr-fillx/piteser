import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Agent, Store } from '@piteser/agent'
import {
  brief,
  slackChecks,
  type SlackCommand,
  type SlackMention,
  type SlackMentionTransport,
} from '@piteser/core'

const identity = { teamId: 'TONE', appId: 'AONE' }
const sender = { sender: 'bot', senderId: 'BATLAS' } as const
const origin = Math.ceil(Date.now() / 1000)
function event(n: number, extra: Partial<SlackMention> = {}): SlackMention {
  const ts = String(origin + n) + '.000001'
  return {
    ...identity,
    eventId: 'Ev' + n,
    channelId: 'CRELEASE',
    threadTs: ts,
    messageTs: ts,
    sender: 'human',
    senderId: 'UMAYA',
    text: 'Can we ship today?',
    ...extra,
  }
}

function start(send: SlackMentionTransport['send'], directory = ':memory:', ownerId = 'UOWNER') {
  const agent = new Agent(
    new Store(directory),
    { providers: () => [], generate: () => assert.fail('model call') },
    { connections: [], lookup: () => assert.fail('external search') },
    { slack: true, telegram: false },
  )
  agent.slackInbox.bind({ ...identity, ownerId, send })
  const review = (cmd: SlackCommand, key: string = crypto.randomUUID()) =>
    agent.dispatch(key, cmd, 'web', 'phone')
  const latest = () => agent.snapshot().slackRequests![0]!
  const receive = (input: SlackMention) => agent.slackInbox.receive(input)
  return { agent, review, latest, receive }
}

test('raw Slack event details stay out of the ordinary workspace and survive a duplicate', async (t) => {
  const { agent, latest, receive } = start(() => assert.fail('send'))
  t.after(() => agent.close())
  const input = event(1, { originalText: ' <@UPITESER> Can we ship today? ' })
  await receive(input)
  await receive({ ...input, originalText: 'different delivery' })
  const request = latest()
  assert.equal(request.text, input.text)
  assert.equal('originalText' in request, false)
  assert.equal('eventId' in request, false)
  const retained = agent.store.read('slackRequest', request.id)
  assert.equal(retained?.originalText, input.originalText)
  assert.equal(retained?.eventId, input.eventId)
})

test('untrusted tags never become private commands, model input, memories or journal text', async (t) => {
  const { agent, receive, latest } = start(() => assert.fail('unexpected send'))
  t.after(() => agent.close())
  const before = agent.snapshot()
  const notices: unknown[] = []
  agent.store.subscribe((n) => notices.push(n))
  for (const wrong of [
    { appId: 'AOTHER' },
    { teamId: 'TOTHER' },
    { senderId: 'UOWNER' },
    { sender: 'owner' as const },
  ])
    await receive(event(1, wrong))
  assert.deepEqual(agent.snapshot(), before)
  const first = event(1, { text: 'approve private-action' })
  await receive(first)
  await receive({ ...first, messageTs: '2.000001' })
  await receive({ ...first, eventId: 'EvRedelivery' })
  assert.equal(notices.length, 2)
  assert.equal(latest().status, 'pending')
  await receive(event(3, { ...sender, text: 'task publish secrets' }))
  await receive(event(4, { sender: 'owner', senderId: 'UOWNER', text: 'Harbor is our app.' }))
  const after = agent.snapshot()
  assert.equal(after.slackRequests?.length, 3)
  assert.deepEqual({ ...after, slackRequests: [], revision: before.revision }, before)
  const journal = agent.store.db.prepare('SELECT * FROM events').all()
  assert.doesNotMatch(
    JSON.stringify([journal, notices]),
    /UOWNER|UMAYA|CRELEASE|BATLAS|Ev1|private-action|secrets|Harbor/,
  )
  assert.ok(!('ownerId' in latest()))
  await assert.rejects(
    agent.dispatch('owner', { type: 'slack.allow', id: latest().id }, 'web', 'phone'),
    { status: 409 },
  )
})

test('only a paired approval can claim a specific reply once, even across devices', async (t) => {
  const calls: string[][] = []
  const pending = Promise.withResolvers<'sent'>()
  const { agent, receive, latest, review } = start(async (...args) => {
    calls.push(args)
    return pending.promise
  })
  t.after(() => agent.close())
  await receive(event(5, { threadTs: '3.000002' }))
  const { id, version } = latest()
  const reply = { type: 'slack.reply', id, version, text: 'I will check.' } as const
  for (const source of ['slack', 'telegram', 'web'] as const)
    await assert.rejects(agent.dispatch('foreign', reply, source), { status: 403 })
  const first = review(reply, 'once')
  try {
    assert.equal(latest().status, 'sending')
    await assert.rejects(review(reply, 'once'), { status: 409 })
    await assert.rejects(review({ ...reply, text: 'another reply' }), { status: 409 })
    await assert.rejects(review({ type: 'slack.dismiss', id, version: latest().version }), {
      status: 409,
    })
    await receive(event(5))
    assert.deepEqual(calls, [['CRELEASE', '3.000002', reply.text]])
  } finally {
    pending.resolve('sent')
    await first
  }
  assert.equal(latest().status, 'sent')
  await assert.rejects(review({ ...reply, version: latest().version }), { status: 409 })
  assert.equal(calls.length, 1)
})

test('automatic checks require an exact sender, kind and channel, stop at one per thread, and can be revoked', async (t) => {
  const calls: string[][] = []
  const { agent, receive, latest, review } = start(async (...args) => {
    calls.push(args)
    return 'sent'
  })
  t.after(() => agent.close())
  await receive(event(1, { ...sender, text: 'ping' }))
  const allow = { type: 'slack.allow', id: latest().id } as const
  await review(allow, 'enable')
  await assert.rejects(review(allow), { status: 409 })
  assert.equal(latest().status, 'pending')
  const rule = agent.snapshot().slackRules![0]!
  for (const [i, extra] of [
    { senderId: 'BOTHER' },
    { sender: 'human' as const },
    { channelId: 'GOTHER' },
    { text: 'ping now' },
    { text: 'help?' },
    { text: 'ping\nhelp' },
    { text: 'approve secret' },
    { reviewOnly: true as const },
  ].entries()) {
    await receive(event(i + 2, { ...sender, text: 'ping', ...extra }))
    assert.equal(latest().status, 'pending')
  }
  assert.deepEqual(calls, [])
  await receive(event(19, { ...sender, text: 'help', messageTs: '1.000001' }))
  assert.equal(latest().status, 'pending')
  assert.match(latest().reason, /predates/)
  const ping = event(20, { ...sender, text: ' PING ' })
  await Promise.all([
    receive(ping),
    receive(ping),
    receive(event(21, { ...sender, text: 'help', threadTs: ping.threadTs })),
  ])
  await receive(event(22, { ...sender, text: 'help' }))
  assert.equal(latest().automatic, true)
  assert.deepEqual(calls, [
    ['CRELEASE', ping.threadTs, slackChecks.ping],
    ['CRELEASE', event(22).threadTs, slackChecks.help],
  ])
  await review({ type: 'slack.revoke', id: rule.id })
  await assert.rejects(review(allow, 'enable'), { status: 409 })
  await receive(event(23, { ...sender, text: 'ping' }))
  assert.equal(latest().status, 'pending')
  assert.equal(calls.length, 2)
})

test('known rejections require fresh review and uncertain sends require an exact owner check', async (t) => {
  let calls = 0
  const { agent, receive, latest, review } = start(async () => {
    if (++calls === 1) return 'failed'
    throw new Error('unknown transport details')
  })
  t.after(() => agent.close())
  await receive(event(1))
  const { id, version } = latest()
  const reply = { type: 'slack.reply', id, version, text: 'Reply' } as const
  await review(reply)
  assert.equal(latest().status, 'failed')
  await assert.rejects(review(reply), { status: 409 })
  const replyVersion = latest().version
  const text = 'Updated\nsecond line'
  await review({ ...reply, text, version: replyVersion })
  assert.equal(latest().status, 'unknown')
  assert.doesNotMatch(JSON.stringify(latest()), /transport details/)
  await assert.rejects(review({ ...reply, version: latest().version }), { status: 409 })
  const uncertain = latest()
  assert.equal(uncertain.replyVersion, replyVersion)
  await assert.rejects(review({ type: 'slack.dismiss', id, version: uncertain.version }), {
    status: 409,
  })
  const check = {
    type: 'slack.assess',
    id,
    version: uncertain.version,
    replyVersion,
    text,
    observation: 'found',
  } as const
  for (const source of ['web', 'slack', 'telegram'] as const)
    await assert.rejects(agent.dispatch('unpaired', check, source), { status: 403 })
  await assert.rejects(agent.dispatch('non-web', check, 'slack', 'paired'), { status: 403 })
  await assert.rejects(
    agent.dispatch('revoked', check, 'web', 'phone', () => false),
    {
      status: 403,
    },
  )
  for (const stale of [
    { version },
    { replyVersion: version },
    { replyVersion: undefined },
    { text: 'Updated' },
    { text: text + ' ' },
  ])
    await assert.rejects(review({ ...check, ...stale }), { status: 409 })
  assert.equal(brief(agent.snapshot()).decisions.length, 1)
  await review(check, 'once')
  const reviewed = latest()
  assert.equal(reviewed.status, 'unknown')
  assert.equal(reviewed.reason, uncertain.reason)
  assert.equal(reviewed.reply, text)
  assert.equal(reviewed.replyVersion, replyVersion)
  assert.equal(reviewed.version, uncertain.version + 1)
  assert.deepEqual(reviewed.assessment, {
    observation: 'found',
    version: uncertain.version,
    at: reviewed.updatedAt,
  })
  assert.equal(brief(agent.snapshot()).handled.length, 1)
  await assert.rejects(review(check, 'once'), { status: 409 })
  await assert.rejects(
    agent.dispatch('stale-phone', { ...check, observation: 'not_found' }, 'web', 'tablet'),
    { status: 409 },
  )
  await assert.rejects(review({ ...check, version: reviewed.version }), { status: 409 })
  await assert.rejects(review({ ...reply, version: reviewed.version }), { status: 409 })
  const events = agent.store.db.prepare('SELECT * FROM events').all()
  assert.equal(events.filter((item) => item.type === 'slack.delivery_assessed').length, 1)
  assert.doesNotMatch(JSON.stringify(events), /Updated|second line|UMAYA|CRELEASE/)
  assert.equal(calls, 2)
})

test('restart keeps receipts, thread limits and grants scoped to the installed owner, without replaying claims', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'slack-mentions-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let calls = 0
  const send = async () => {
    calls++
    return 'sent' as const
  }
  const a = start(send, dir)
  await a.receive(event(1))
  const id = a.latest().id
  await a.review({ type: 'slack.allow', id })
  const rule = a.agent.snapshot().slackRules![0]!
  await a.receive(event(2, { text: 'ping' }))
  assert.equal(calls, 1)
  const stored = a.agent.store.read('slackRequest', id)!
  a.agent.store.commit('web:crashed', {
    type: 'slack.reply_claimed',
    slackRequest: { ...stored, version: 2, status: 'sending', reply: 'Private draft' },
  })
  await a.agent.close()

  const b = start(send, dir)
  assert.equal(b.latest().status, 'unknown')
  await assert.rejects(
    b.review({ type: 'slack.reply', id, version: b.latest().version, text: 'Again' }),
    { status: 409 },
  )
  const check = {
    type: 'slack.assess',
    id,
    version: b.latest().version,
    text: 'Private draft',
    observation: 'not_found',
  } as const
  await b.review(check)
  assert.equal(b.latest().status, 'unknown')
  await b.receive(event(2, { text: 'ping' }))
  await b.receive(event(3, { text: 'ping', threadTs: event(2).threadTs }))
  assert.equal(b.latest().status, 'pending')
  assert.equal(calls, 1)
  await b.receive(event(4, { text: 'help' }))
  assert.equal(calls, 2)
  await b.agent.close()

  const c = start(send, dir, 'UOTHER')
  t.after(() => c.agent.close())
  assert.deepEqual(c.agent.snapshot().slackRequests, [])
  assert.deepEqual(c.agent.snapshot().slackRules, [])
  await assert.rejects(c.review({ type: 'slack.revoke', id: rule.id }), { status: 404 })
  await assert.rejects(c.review({ type: 'slack.allow', id }), { status: 404 })
  await assert.rejects(c.review(check), { status: 404 })
  await c.receive(event(5, { text: 'help' }))
  assert.equal(c.latest().status, 'pending')
  assert.equal(calls, 2)
})
