import assert from 'node:assert/strict'
import { slackHistory } from '@piteser/slack'
import { intakeResult } from '@piteser/core/operations/intake'
import { activityResult } from '@piteser/core/operations/activity'
import { workResult } from '@piteser/core/operations/work'
import { auth, identity, settings } from '../../demo/fixture.ts'
import { scenario } from '../harness.ts'

// A live mention may arrive long before the monitor is enabled. Scan a busy
// channel, turn a later owner-tagged question into a private assignment, then
// recover the same timestamp through the paired UI after a process restart.
export default scenario('history', async (sim) => {
  const start = sim.now()
  const stamp = (offset: number) => ((start + offset) / 1000).toFixed(6)
  const root = stamp(-86400000)
  const room = {
    id: 'CTEAM',
    name: 'team-ai',
    is_archived: false,
    is_shared: false,
    is_ext_shared: false,
  }
  const author = {
    type: 'message',
    bot_id: 'BTEAM',
    user: 'UAGENT',
    app_id: 'AAGENT',
    team: identity.teamId,
    bot_profile: { id: 'BTEAM', name: 'Team Agent', team_id: identity.teamId },
  }
  const mention = (recipient: string, offset: number, body: string) => ({
    ...author,
    thread_ts: root,
    ts: stamp(offset),
    text: '<@' + recipient + '> ' + body,
    blocks: [
      {
        type: 'rich_text',
        block_id: 'r',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'user', user_id: recipient },
              { type: 'text', text: ' ' + body },
            ],
          },
        ],
      },
    ],
  })
  const original = mention(auth.user_id, -86300000, 'Investigate the missing CashMine A4 answer.')
  const follow = mention(identity.ownerId, 32000, 'Why did the A4 request get no reply?')
  const other = {
    ...mention(auth.user_id, -86200000, 'Unrelated FillX request.'),
    bot_id: 'BOTHER',
    bot_profile: undefined,
  }
  const size = sim.choose([10, 115, 164])
  const noise = Array.from({ length: size }, (_, i) => ({
    type: 'message',
    user: 'UOTHER',
    thread_ts: root,
    ts: stamp(i + 30),
    text: 'private-chatter-' + i,
  }))
  const parent = {
    type: 'message',
    user: 'UOTHER',
    ts: root,
    text: 'private-root',
    latest_reply: follow.ts,
    reply_count: size + 3,
  }
  const seen: string[] = []
  let joined = true
  const reader = slackHistory(
    settings,
    { botId: auth.bot_id, botUserId: auth.user_id },
    async (url, init) => {
      const request = new Request(url, init)
      const { origin, pathname, searchParams } = new URL(request.url)
      assert.equal(origin, 'https://slack.com')
      assert.equal(request.method, 'GET')
      assert.equal(request.headers.get('authorization'), 'Bearer ' + settings.botToken)
      assert.equal(request.redirect, 'error')
      const cursor = searchParams.get('cursor')
      seen.push(pathname + (cursor ? '/' + cursor : ''))
      const result = (data: object) => Response.json({ ok: true, ...data })
      if (pathname === '/api/users.conversations') return result({ channels: joined ? [room] : [] })
      assert.equal(searchParams.get('channel'), room.id)
      if (pathname === '/api/conversations.history') {
        return cursor === 'older'
          ? result({ messages: [parent] })
          : result({ messages: [], has_more: true, response_metadata: { next_cursor: 'older' } })
      }
      assert.equal(pathname, '/api/conversations.replies')
      assert.equal(searchParams.get('ts'), root)
      if (!cursor)
        return result({
          messages: [parent, original, other, ...noise],
          response_metadata: { next_cursor: 'next' },
        })
      assert.equal(cursor, 'next')
      return result({
        messages: [follow, { ...follow, ts: stamp(33000), thread_ts: stamp(34000) }],
      })
    },
  )
  const prompts: string[] = []
  let sends = 0
  const app = await sim.boot({
    slack: {
      ...identity,
      async send() {
        sends++
        return 'sent'
      },
    },
    autoBoard: true,
    decisions: true,
    services: {
      connections: [],
      async lookup() {
        throw new Error('Unexpected external lookup')
      },
      specialists: {
        scopes: {},
        async read() {
          return 'Private simulation, no project data.'
        },
      },
    },
    models: {
      providers: () => [
        { id: 'cod', label: 'Codex', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate(input) {
        prompts.push(input.prompt)
        if (input.slackDecision) yield '{"intent":"investigate"}'
        else if (input.boardRole === 'coordinator')
          yield JSON.stringify({
            summary: 'The answer was not delivered.',
            reply: 'The review finished privately.',
          })
        else yield 'The review has no delivery receipt.'
      },
    },
  })
  app.agent.attachSlackHistory(identity, reader)
  const state = () => app.agent.snapshot().slackMonitoring!
  const recover = (requestId: string, status = 200) =>
    app.send(
      '/api/commands',
      {
        requestId,
        command: {
          type: 'slack.recover',
          expected: state().expected,
          channelId: room.id,
          threadTs: root,
          messageTs: follow.ts,
        },
      },
      status,
    )
  await recover('no-consent', 409)
  assert.equal(seen.length, 0)
  await app.send('/api/commands', {
    requestId: 'enable',
    command: { type: 'slack.monitor', expected: state().expected, enabled: true },
  })
  const done = Promise.withResolvers<string>()
  const detach = app.store.subscribe((notice) => {
    if (
      ['discussion.completed', 'discussion.failed', 'slack.delegation_skipped'].includes(
        notice.type,
      )
    )
      done.resolve(notice.type)
  })
  try {
    await sim.advance(0)
    await sim.advance(90000)
    assert.equal(state().error, undefined)
    assert.equal(await done.promise, 'discussion.completed')
  } finally {
    detach()
  }
  assert.ok(seen.includes('/api/conversations.history/older'))
  assert.ok(seen.includes('/api/conversations.replies/next'))
  assert.ok(prompts.length > 1)
  assert.ok(prompts.every((prompt) => prompt.includes('missing CashMine A4 answer')))
  const intake = await app.read('intake', intakeResult)
  assert.equal(intake.view, 'feed')
  assert.equal(intake.entries.length, 1)
  const item = intake.entries[0]!
  assert.equal(item.sender, author.bot_profile.name)
  const source = await app.read('intake', intakeResult, { focus: item.ref })
  assert.equal(source.view, 'source')
  assert.equal(source.detail?.origin.kind, 'slack')
  assert.equal(source.detail.origin.observed, 'owner')
  assert.equal(source.detail.origin.originalText, follow.text)
  assert.equal(source.detail.context.root, undefined)
  const work = await app.read('work', workResult)
  assert.equal(work.total, 1)
  assert.equal(work.items[0]!.delivery?.pending, 1)
  assert.ok(work.items[0]!.agents.some((person) => person.id === 'cashmine-engineer'))
  assert.doesNotMatch(
    JSON.stringify([prompts, source, work]),
    /private-root|private-chatter|Unrelated FillX|xoxb-fixture/,
  )
  const calls = prompts.length
  sim.step('Two pages of history, one admitted question, same-author context only', { size, calls })
  await app.restart()
  app.agent.attachSlackHistory(identity, reader)
  await recover('repeat-recovery')
  assert.equal((await app.read('work', workResult)).total, 1)
  const delivery = await app.read('activity', activityResult, { stage: 'delivery' })
  assert.equal(delivery.entries.length, 0)
  joined = false
  await recover('membership-lost', 502)
  assert.equal(prompts.length, calls)
  assert.equal(sends, 0)
  sim.step('An exact replay and a lost membership neither re-run the assignment nor send', {
    sends,
  })
})
