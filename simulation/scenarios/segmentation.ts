import assert from 'node:assert/strict'
import type { SlackMention } from '@piteser/core'
import { activityResult } from '@piteser/core/operations/activity'
import { intakeResult } from '@piteser/core/operations/intake'
import { workResult } from '@piteser/core/operations/work'
import { slackHistory } from '@piteser/slack'
import { makeRouter } from '../../packages/slack/src/router.ts'
import { auth, identity, message, settings } from '../../demo/fixture.ts'
import { scenario } from '../harness.ts'

export default scenario('segmentation', async (sim) => {
  const now = sim.now()
  const stamp = (i: number) => ((now - 120000 + i * 1000) / 1000).toFixed(6)
  const prompts: string[] = []
  const checks: string[] = []
  const app = await sim.boot({
    slack: { ...identity, send: () => assert.fail('Unexpected delivery') },
    autoBoard: true,
    decisions: true,
    services: {
      connections: [],
      lookup: () => assert.fail('Unexpected external lookup'),
      specialists: {
        scopes: {
          'cashmine-maintainer': { repos: [], aws: true, github: true, privateResearch: true },
        },
        async read(_bot, query, _signal, aws, _record, mode) {
          if (mode || aws) checks.push(query)
          return 'Private report'
        },
      },
    },
    models: {
      providers: () => [
        { id: 'cod', label: 'Codex', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate(input) {
        if (input.slackDecision) {
          prompts.push(input.prompt)
          yield '{"intent":"investigate"}'
        } else if (input.boardRole === 'coordinator') {
          yield '{"summary":"Private report","reply":"Private draft"}'
        } else yield 'Private report'
      },
    },
  })
  const live = makeRouter(
    identity,
    () => assert.fail('Unexpected command'),
    () => assert.fail('Unexpected delivery'),
    () => assert.fail('Invalid mention'),
    (event) => app.agent.slackInbox.receive(event),
  )
  const room = {
    id: 'CTEAM',
    name: 'team-ai',
    is_archived: false,
    is_shared: false,
    is_ext_shared: false,
  }
  const post = (root: number, n: number, text: string) => ({
    type: 'message',
    user: 'UMAYA',
    team: identity.teamId,
    ts: stamp(n),
    ...(root === n ? { reply_count: 2, latest_reply: stamp(n + 2) } : { thread_ts: stamp(root) }),
    text,
  })
  const receive = async (root: number, n: number, input: string | SlackMention) => {
    const done = Promise.withResolvers<string>()
    const detach = app.store.subscribe(({ type }) => {
      if (['discussion.completed', 'discussion.failed', 'slack.delegation_skipped'].includes(type))
        done.resolve(type)
    })
    checks.length = 0
    try {
      if (typeof input === 'string') {
        const envelope = message(
          {
            ...post(root, n, '<@UBOT> ' + input),
            type: 'app_mention',
            channel_type: 'channel',
            channel: room.id,
          },
          { event_id: 'event-' + n },
        )
        assert.equal(await live(envelope), 'received')
      } else await app.agent.slackInbox.receive(input)
      assert.equal(await done.promise, 'discussion.completed')
    } finally {
      detach()
    }
    const source = app.store.list('slackRequest').find((row) => row.messageTs === stamp(n))!
    const brief = app.store.read('discussion', 'brief-' + source.id)!
    const ref = { kind: 'slack', id: source.id } as const
    const work = (await app.read('work', workResult, { lookup: ref })).items[0]!
    return { ref, source, brief, work, prompt: prompts.at(-1)! }
  }
  const question = 'Investigate CashMine settlement data.'
  const change = 'New work: investigate FillX quotes, Piteser.'
  const reminder = 'Any update?'
  const posts = [post(1, 1, '<@UBOT> ' + question), post(1, 2, change), post(1, 3, reminder)]
  const history = slackHistory(
    settings,
    { botId: auth.bot_id, botUserId: auth.user_id },
    async (url, init) => {
      const path = new URL(new Request(url, init).url).pathname
      if (path === '/api/users.conversations') return Response.json({ ok: true, channels: [room] })
      if (path === '/api/conversations.history')
        return Response.json({ ok: true, messages: [posts[0]] })
      assert.equal(path, '/api/conversations.replies')
      return Response.json({ ok: true, messages: posts })
    },
  )
  const data = await history.scan(
    room.id,
    { since: now - 120000, until: now, threads: [], recovered: false },
    new AbortController().signal,
  )
  assert.deepEqual(
    data.map((event) => event.observed),
    ['direct', 'name', 'thread'],
  )
  for (const [i, path] of ['history', 'live'].entries()) {
    const root = i * 10 + 1
    const first = await receive(root, root, i ? question : data[0]!)
    const second = await receive(root, root + 1, i ? change : data[1]!)
    await app.restart()
    const third = await receive(root, root + 2, i ? reminder : data[2]!)
    assert.deepEqual(
      third.brief.run?.delegation?.specialists.map((s) => s.id),
      ['fillx-engineer'],
    )
    assert.notEqual(first.work.id, second.work.id)
    assert.equal(third.work.id, second.work.id)
    assert.equal(third.work.project, 'fillx')
    for (const prompt of [third.prompt, third.brief.body]) {
      assert.match(prompt, /FillX quotes/)
      assert.doesNotMatch(prompt, /CashMine|Private report/)
    }
    assert.equal(third.source.routing?.decision, 'continue')
    assert.equal(third.source.routing?.workId, second.source.id)
    assert.deepEqual(third.source.routing?.context, [
      { id: second.source.id, messageTs: second.source.messageTs },
    ])
    assert.ok(!('historyContext' in third.source))
    sim.step(
      'An explicit project change controls classification and assignment after restart',
      path,
    )
  }

  // Exact recovery may see a verified split that was never admitted.
  const earlier = await receive(41, 41, question)
  posts.splice(
    0,
    posts.length,
    post(41, 41, '<@UBOT> ' + question),
    post(41, 42, change),
    post(41, 43, reminder),
  )
  const recovered = await history.replay(
    { channelId: room.id, threadTs: stamp(41), messageTs: stamp(43) },
    new AbortController().signal,
  )
  assert.ok(recovered)
  const replay = await receive(41, 43, recovered)
  assert.notEqual(earlier.work.id, replay.work.id)
  assert.equal(replay.work.project, 'fillx')
  assert.deepEqual(
    replay.source.routing?.context.map(({ messageTs, id }) => ({ messageTs, id })),
    [{ messageTs: stamp(42), id: undefined }],
  )
  assert.doesNotMatch(replay.prompt, /CashMine/)
  await app.restart()
  const afterReplay = await receive(41, 44, 'Which prices changed?')
  assert.equal(afterReplay.work.id, replay.work.id)
  assert.match(afterReplay.prompt, /FillX quotes/)
  const calls = prompts.length
  await app.agent.slackInbox.receive({
    ...recovered,
    messageTs: stamp(45),
    eventId: 'missing-scope',
    historyContext: [],
  })
  const held = app.store.list('slackRequest').find((item) => item.messageTs === stamp(45))!
  assert.equal(held.routing?.decision, 'hold')
  assert.equal(held.followupContext, undefined)
  assert.equal(prompts.length, calls)
  assert.equal(app.store.read('slackWork', held.id), undefined)
  sim.step('An unadmitted split has no local receipt. A missing history turn requires review.')

  const recover = async (root: number, n: number) => {
    const event = await history.replay(
      { channelId: room.id, threadTs: stamp(root), messageTs: stamp(n) },
      new AbortController().signal,
    )
    assert.ok(event)
    return event
  }
  const beforeSplit = await receive(5, 5, question)
  const previousReply = await receive(5, 7, reminder)
  assert.equal(previousReply.work.id, beforeSplit.work.id)
  posts.splice(
    0,
    posts.length,
    post(5, 5, '<@UBOT> ' + question),
    post(5, 6, change),
    post(5, 7, '<@UBOT> ' + reminder),
    post(5, 8, 'Any further news?'),
  )
  const split = await receive(5, 8, await recover(5, 8))
  assert.equal(split.work.project, 'fillx')
  assert.notEqual(split.work.id, beforeSplit.work.id)
  assert.equal(split.source.followupContext, change)
  assert.deepEqual(app.store.read('discussion', previousReply.brief.id), previousReply.brief)
  await app.restart()
  const continuedSplit = await receive(5, 9, 'Which quotes?')
  assert.equal(continuedSplit.work.id, split.work.id)
  assert.doesNotMatch(continuedSplit.brief.body, /CashMine|Any update/)
  sim.step(
    'A split first discovered on replay excludes replies already assigned to an earlier goal',
  )

  // Only the first and third posts enter Intake. A direct follow-up must
  // restore the history-only correction between them, even after a restart.
  const mixed = async (root: number) => {
    const restriction = 'Only December.\n\nExclude the January cohort.'
    posts.splice(
      0,
      posts.length,
      post(root, root, '<@UBOT> ' + question),
      post(root, root + 1, '<@UBOT> ' + restriction),
      post(root, root + 2, reminder),
    )
    const goal = await receive(root, root, await recover(root, root))
    const recovered = await receive(root, root + 2, await recover(root, root + 2))
    const prior = recovered.source.routing!.context
    assert.deepEqual(
      prior.map((ref) => ref.id),
      [goal.ref.id, undefined],
    )
    assert.equal(prior[1]?.messageTs, stamp(root + 1))
    assert.equal(recovered.work.id, goal.work.id)
    return { goal, recovered, restriction }
  }
  const hybrid = await mixed(101)
  const expected = [question, hybrid.restriction, reminder]
  for (const [n, text] of [
    [104, 'Which of those are pending?'],
    [105, 'Any remaining?'],
  ] as const) {
    await app.restart()
    const next = await receive(101, n, text)
    assert.equal(next.work.id, hybrid.goal.work.id)
    assert.equal(next.source.followupContext, expected.join('\n\n'))
    assert.deepEqual(
      next.source.routing?.context.map((ref) => ref.messageTs),
      expected.map((_, i) => stamp(101 + i)),
    )
    assert.equal(
      next.brief.body,
      text + '\n\nEarlier request in this thread\n' + expected.join('\n\n'),
    )
    assert.deepEqual(JSON.parse(next.prompt), { current: text, earlier: expected.join('\n\n') })
    assert.equal(checks.length, 0)
    expected.push(text)
  }
  const other = await receive(101, 106, 'What changed in FillX quotes?')
  assert.notEqual(other.work.id, hybrid.goal.work.id)
  assert.equal(other.work.project, 'fillx')
  assert.doesNotMatch(other.brief.body, /CashMine|December|January/)
  sim.step('Live replies restore mixed history in order once per message, without extending access')

  const unavailable = await mixed(111)
  await app.restart()
  const { id, version } = unavailable.recovered.source
  await app.agent.dispatch(
    'dismiss-recovered',
    { type: 'slack.dismiss', id, version },
    'web',
    'paired',
  )
  const beforeHold = prompts.length
  const missing = message(
    {
      ...post(111, 114, '<@UBOT> Which of those are pending?'),
      type: 'app_mention',
      channel_type: 'channel',
      channel: room.id,
    },
    { event_id: 'missing-recovered' },
  )
  assert.equal(await live(missing), 'received')
  await sim.advance(0)
  const blocked = app.store.list('slackRequest').find((entry) => entry.messageTs === stamp(114))!
  assert.equal(blocked.routing?.decision, 'hold')
  assert.equal(blocked.routing?.reason, 'unavailable')
  assert.equal(blocked.followupContext, undefined)
  assert.equal(prompts.length, beforeHold)
  assert.equal(app.store.read('discussion', 'brief-' + blocked.id), undefined)
  sim.step('A dismissed recovered receipt cannot supply hidden scope to later live research')

  const changes = ['unchanged', 'project', 'scope', 'deleted', 'edited'] as const
  for (const [index, mutation] of changes.entries()) {
    const root = 51 + index * 10
    const goal = post(root, root, '<@UBOT> Investigate CashMine referrals.')
    const limit = post(root, root + 1, '<@UBOT> Only December.')
    posts.splice(0, posts.length, goal, limit, post(root, root + 2, reminder))
    const initial = await receive(root, root + 2, await recover(root, root + 2))
    assert.match(initial.brief.body, /CashMine referrals/)
    assert.match(initial.brief.body, /Only December/)
    const saved = initial.source.routing!.context
    assert.equal(saved.length, 2)
    assert.ok(saved.every((entry) => !entry.id && entry.fingerprint))
    const review = app.agent
      .snapshot()
      .slackRequests?.find((entry) => entry.id === initial.source.id)
    assert.match(review?.followupContext ?? '', /Only December/)
    assert.equal(review?.routing, undefined)
    await app.restart()
    if (mutation === 'project') goal.text = '<@UBOT> Investigate FillX quotes.'
    if (mutation === 'scope') limit.text = '<@UBOT> Only November.'
    if (mutation === 'deleted') posts.splice(1, 1)
    if (mutation === 'edited')
      Object.assign(limit, {
        text: '<@UBOT> Any month.',
        edited: { user: limit.user, ts: stamp(root + 3) },
      })
    posts.push(post(root, root + 4, 'Any further news?'))
    const next = await recover(root, root + 4)
    if (mutation === 'unchanged') {
      const continued = await receive(root, root + 4, next)
      assert.equal(continued.work.id, initial.work.id)
      assert.deepEqual(continued.source.routing?.context.slice(0, 2), saved)
      assert.match(continued.prompt, /CashMine referrals/)
      assert.match(continued.brief.body, /Only December/)
      assert.equal(checks.length, 0)
    } else {
      const calls = prompts.length
      await app.agent.slackInbox.receive(next)
      await sim.advance(0)
      const source = app.store
        .list('slackRequest')
        .find((item) => item.messageTs === next.messageTs)!
      assert.equal(source.routing?.decision, 'hold')
      assert.equal(source.routing?.reason, 'unavailable')
      assert.equal(source.followupContext, undefined)
      assert.equal(prompts.length, calls)
      assert.equal(app.store.read('slackWork', source.id), undefined)
      assert.equal(app.store.read('discussion', 'brief-' + source.id), undefined)
    }
    assert.deepEqual(app.store.read('discussion', initial.brief.id), initial.brief)
    assert.deepEqual(
      app.store.read('slackRequest', initial.source.id)?.routing,
      initial.source.routing,
    )
    sim.step('Exact replay validates every original history contribution after restart', mutation)
  }

  const first = await receive(21, 21, 'Which CashMine referrals are pending?')
  assert.equal(checks.length, 1)
  const correction = await receive(21, 22, 'Only consider the December cohort.')
  assert.equal(checks.length, 0)
  await app.restart()
  const third = await receive(21, 23, 'Which of those are still waiting?')
  assert.equal(checks.length, 0)
  assert.equal(third.work.id, first.work.id)
  assert.equal(correction.work.id, first.work.id)
  for (const prompt of [third.prompt, third.brief.body]) {
    assert.match(prompt, /CashMine referrals/)
    assert.match(prompt, /December cohort/)
    assert.doesNotMatch(prompt, /Private report/)
  }
  assert.deepEqual(
    third.source.routing?.context.map((r) => r.id),
    [first.ref.id, correction.ref.id],
  )
  sim.step('A scope correction survives a restart and does not authorize live project checks')

  const original = await receive(31, 31, 'Which CashMine referrals are pending?')
  const follow = await receive(31, 33, 'Which of those are still waiting?')
  const late = await receive(31, 32, 'New work: Which CashMine invoices lack dates?')
  assert.notEqual(late.work.id, original.work.id)
  for (const restart of [false, true]) {
    if (restart) await app.restart()
    const saved = app.store.read('slackRequest', follow.source.id)!
    assert.deepEqual(saved.routing, follow.source.routing)
    assert.deepEqual(app.store.read('discussion', follow.brief.id), follow.brief)
    const activity = await app.read('activity', activityResult, { work: follow.ref })
    assert.equal(activity.selected?.id, original.work.id)
    const source = await app.read('intake', intakeResult, { focus: follow.ref })
    assert.equal(source.view, 'source')
    assert.deepEqual(source.detail?.work, original.ref)
    assert.deepEqual(
      source.detail?.context.entries.map((row) => row.relation),
      ['start', 'other', 'continued'],
    )
    assert.equal(
      (await app.read('work', workResult, { lookup: follow.ref })).items[0]?.id,
      original.work.id,
    )
  }
  const latest = await receive(31, 34, 'Any news?')
  assert.equal(latest.work.id, late.work.id)
  assert.match(latest.brief.body, /invoices/)
  assert.doesNotMatch(latest.brief.body, /referrals|still waiting/)
  sim.step('A late split applies to future work without rewriting completed assignments')
})
