import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { Agent, Store, projectResearch, type ResearchSource } from '@piteser/agent'
import { brief, type SlackCommand, type SlackMentionTransport } from '@piteser/core'

const match = {
  repo: 'example/portal',
  sha: 'f'.repeat(40),
  path: 'src/view.ts',
  line: 14,
  terms: ['welcome panel'],
  exact: true,
}
const found = { checked: 1, unavailable: 0, hits: [match] }
const typo = 'Fix the typo in "Welcome panel".'
const move = 'Move the "Weekly analytics" post every Monday from Google Chat to Slack.'
const identity = { teamId: 'TTEAM', appId: 'AAPP', ownerId: 'UOWNER' }
function start(
  source?: ResearchSource,
  send: SlackMentionTransport['send'] = () => assert.fail('unexpected Slack post'),
  store = new Store(':memory:'),
  ownerId = identity.ownerId,
) {
  const agent = new Agent(
    store,
    { providers: () => [], generate: () => assert.fail('unexpected model') },
    {
      lookup: () => assert.fail('unexpected network lookup'),
      connections: [],
      ...(source ? { research: source } : {}),
    },
    { slack: true, telegram: false },
  )
  agent.slackInbox.bind({ ...identity, ownerId, send })
  const post = (text: string, ts = '1.01') =>
    agent.slackInbox.receive({
      teamId: identity.teamId,
      appId: identity.appId,
      eventId: 'event' + ts,
      channelId: 'CTEAM',
      messageTs: ts,
      threadTs: '1.00',
      sender: 'bot',
      senderId: 'BPEER',
      text,
    })
  const latest = () => agent.snapshot().slackRequests![0]!
  const paired = (input: SlackCommand, key: string = crypto.randomUUID()) =>
    agent.dispatch(key, input, 'web', 'owner-device')
  return { agent, post, latest, paired }
}

test('a paired owner can refine a Slack investigation without starting work or posting a reply', async (t) => {
  let evidence = found
  let attempts = 0
  let messages = 0
  const { agent, post, paired } = start(async () => evidence)
  t.after(() => agent.close())

  async function investigate(text: string) {
    const ts = '1.0' + ++messages
    await post(text, ts)
    const request = () => agent.snapshot().slackRequests!.find((item) => item.messageTs === ts)!
    const { id, version } = request()
    return async (result: typeof found, expected: 'implement' | 'review' | 'clarify') => {
      evidence = result
      const finished = Promise.withResolvers<void>()
      const detach = agent.store.subscribe((event) => {
        if (
          event.id === id &&
          ['slack.research_completed', 'slack.research_failed'].includes(event.type)
        )
          finished.resolve()
      })
      try {
        await paired({ type: 'slack.research', id, version }, 'check-' + ++attempts)
        await finished.promise
      } finally {
        detach()
      }
      const updated = request()
      assert.equal(updated.status, 'pending')
      assert.equal(updated.reply, undefined)
      assert.equal(updated.research?.decision, expected)
      assert.deepEqual(updated.research.evidence, result.hits)
      assert.ok(updated.research.summary)
      return updated.research.summary
    }
  }

  const wording = await investigate(typo)
  await wording({ ...found, unavailable: 1 }, 'clarify')
  await wording({ ...found, hits: [match, { ...match, path: 'src/second.ts' }] }, 'clarify')
  await wording(found, 'implement')
  const release = await investigate(typo + ' Then deploy it.')
  await release(found, 'review')
  const billing = await investigate('Fix the typo in "Billing settings".')
  await billing(found, 'review')
  const unspecified = await investigate('any update?')
  await unspecified({ checked: 0, unavailable: 0, hits: [] }, 'clarify')

  const migration = await investigate(move)
  const daily = { ...match, terms: ['weekly analytics', 'telegram', 'daily'] }
  const weekly = { ...match, terms: ['weekly analytics', 'weekly', 'google chat'] }
  await migration({ ...found, hits: [daily] }, 'clarify')
  assert.match(
    await migration({ ...found, hits: [{ ...daily, exact: false }] }, 'clarify'),
    /daily Telegram/,
  )
  await migration({ ...found, hits: [{ ...weekly, exact: false }] }, 'clarify')
  await migration({ ...found, hits: [weekly] }, 'review')
  const reverse = await investigate('Move notifications from Slack to Google Chat.')
  assert.doesNotMatch(await reverse(found, 'review'), /Google Chat sender/)
  const compare = await investigate('Compare Slack and Google Chat.')
  assert.doesNotMatch(await compare(found, 'review'), /migration/)
  assert.equal(agent.snapshot().tasks.length, 0)
})

test('only a paired owner can research stored text, no payload overrides or automatic sends', async (t) => {
  const search = Promise.withResolvers<typeof found>()
  const read: string[] = []
  const { agent, post, latest, paired } = start(async (text) => {
    read.push(text)
    return search.promise
  })
  t.after(() => agent.close())
  await post(move)
  const { id, version } = latest()
  const input = { type: 'slack.research', id, version } as const
  assert.equal(latest().research, undefined)
  for (const source of ['slack', 'telegram', 'web'] as const)
    await assert.rejects(agent.dispatch('bad', input, source), { status: 403 })
  await assert.rejects(paired({ ...input, version: 3 }), { status: 409 })
  assert.deepEqual(read, [])
  await paired(input, 'read1')
  const running = latest()
  assert.equal(running.research?.status, 'running')
  assert.equal(running.version, version)
  await assert.rejects(paired(input), { status: 409 })
  await assert.rejects(paired(input, 'read1'), { status: 409 })
  assert.deepEqual(read, [move])
  search.resolve(found)
  await t.waitFor(() => latest().research?.status === 'completed')
  assert.equal(latest().research?.decision, 'clarify')
  assert.equal(latest().status, 'pending')
  assert.equal(latest().reply, undefined)
  assert.equal(agent.snapshot().tasks.length, 0)
  assert.deepEqual(
    agent.store.db
      .prepare("select type from events where type like 'slack.research_%' order by revision")
      .all()
      .map((e) => e.type),
    ['slack.research_requested', 'slack.research_completed'],
  )
  assert.doesNotMatch(
    JSON.stringify(agent.store.db.prepare('select * from events').all()),
    /portal|Weekly|src\/view/,
  )
  await paired({ type: 'slack.dismiss', id, version })
  await assert.rejects(paired({ ...input, version: latest().version }), { status: 409 })
})

test('reply claims and private research finish independently, resolution never repeats a send', async (t) => {
  const posts: string[][] = []
  const reply = Promise.withResolvers<'sent'>()
  const research = Promise.withResolvers<typeof found>()
  const { agent, post, latest, paired } = start(
    () => research.promise,
    async (...args) => {
      posts.push(args)
      return reply.promise
    },
  )
  t.after(() => agent.close())
  await post(typo)
  const { id, version } = latest()
  await paired({ type: 'slack.research', id, version })
  const sending = paired({ type: 'slack.reply', id, version, text: 'Checking.' })
  assert.equal(latest().status, 'sending')
  research.resolve(found)
  await t.waitFor(() => latest().research?.decision === 'implement')
  assert.equal(latest().status, 'sending')
  reply.resolve('sent')
  await sending
  assert.equal(latest().status, 'sent')
  assert.deepEqual(latest().research?.evidence, [match])
  const stale = {
    type: 'slack.resolve',
    id,
    version: latest().version,
    runId: latest().research!.runId,
  } as const
  const recheck = { type: 'slack.research', id, version: latest().version } as const
  await paired(recheck)
  await t.waitFor(() => latest().research?.status === 'completed')
  await assert.rejects(paired(stale), { status: 409 })
  const end = { ...stale, runId: latest().research!.runId }
  await paired(end)
  assert.equal(latest().resolved, true)
  assert.equal(latest().reply, 'Checking.')
  await assert.rejects(paired(end), { status: 409 })
  await assert.rejects(paired(recheck), { status: 409 })
  assert.deepEqual(posts, [['CTEAM', '1.00', 'Checking.']])
})

test('a missing reply closes only its delivery check and leaves private research for the owner', async (t) => {
  const gate = Promise.withResolvers<typeof found>()
  let calls = 0
  const { agent, post, latest, paired } = start(
    () => gate.promise,
    async () => {
      calls++
      return 'unknown'
    },
  )
  t.after(async () => {
    gate.resolve(found)
    await agent.close()
  })
  await post(typo)
  const { id, version } = latest()
  await paired({ type: 'slack.research', id, version })
  await paired({ type: 'slack.reply', id, version, text: 'Checking now.' })
  const pending = latest()
  const groups = () => brief(agent.snapshot())
  assert.equal(groups().decisions.length, 1)
  await paired({
    type: 'slack.assess',
    id,
    version: pending.version,
    replyVersion: version,
    text: pending.reply!,
    observation: 'not_found',
  })
  assert.equal(groups().following.length, 1)
  assert.equal(groups().handled.length, 0)
  gate.resolve(found)
  await t.waitFor(() => latest().research?.status === 'completed')
  assert.equal(groups().decisions.length, 1)
  const marked = {
    type: 'slack.resolve',
    id,
    runId: pending.research!.runId,
    version: latest().version,
  } as const
  await assert.rejects(paired({ ...marked, version: pending.version }), { status: 409 })
  await paired(marked)
  assert.equal(groups().handled.length, 1)
  assert.equal(latest().assessment?.observation, 'not_found')
  assert.equal(latest().status, 'unknown')
  assert.equal(calls, 1)
})

test('missing configuration, interrupted jobs and unavailable checkouts cannot authorize changes', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'mention-research-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, 'projects.json')
  assert.equal(projectResearch(file), undefined)
  writeFileSync(file, JSON.stringify([{ repo: 'demo/app', path: '../other' }]), { mode: 0o600 })
  assert.equal(projectResearch(file), undefined)
  writeFileSync(file, JSON.stringify([{ repo: 'demo/app', path: folder }]))
  symlinkSync(file, file + '.link')
  assert.equal(projectResearch(file + '.link'), undefined)
  const first = start(undefined, undefined, new Store(folder))
  await first.post(typo)
  const { id, version } = first.latest()
  const input = { type: 'slack.research', id, version } as const
  await assert.rejects(first.paired(input), { status: 503 })
  first.agent.store.commit('test-interruption', {
    type: 'slack.research_requested',
    slackResearch: { id, runId: 'interrupted', status: 'running', startedAt: Date.now() },
  })
  await first.agent.close()
  const restarted = start(projectResearch(file), undefined, new Store(folder))
  assert.equal(restarted.latest().research?.status, 'failed')
  await restarted.paired(input)
  await t.waitFor(() => restarted.latest().research?.status === 'failed')
  assert.equal(restarted.latest().research?.decision, undefined)
  assert(!JSON.stringify(restarted.agent.snapshot()).includes(folder))
  await restarted.agent.close()
  const different = start(async () => found, undefined, new Store(folder), 'UOTHER')
  assert.deepEqual(different.agent.snapshot().slackRequests, [])
  await assert.rejects(different.paired(input), { status: 404 })
  await different.agent.close()
})
