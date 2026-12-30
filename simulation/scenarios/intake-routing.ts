import assert from 'node:assert/strict'
import type { SlackMention } from '@piteser/core'
import { intakeResult } from '@piteser/core/operations/intake'
import { scenario } from '../harness.ts'

export default scenario('intake-routing', async (sim) => {
  const slack = {
    teamId: 'TLOCAL',
    appId: 'AAPP',
    ownerId: 'UOWNER',
    send: () => assert.fail('No Slack delivery expected'),
  }
  const prompts: string[] = []
  const app = await sim.boot({
    slack,
    decisions: true,
    autoBoard: true,
    models: {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate(input) {
        assert.ok(input.slackDecision)
        prompts.push(input.prompt)
        yield '{"intent":"review"}'
      },
    },
  })
  // Native timestamps less than a millisecond apart still identify distinct messages.
  const stamp = (n: number) => Math.floor(sim.now() / 1000) + '.' + String(n).padStart(9, '0')
  const history = (n: number, text: string) => ({
    messageTs: stamp(n),
    observed: 'direct' as const,
    text,
  })
  async function arrive(n: number, text: string, changes: Partial<SlackMention> = {}) {
    const mention: SlackMention = {
      teamId: slack.teamId,
      appId: slack.appId,
      channelId: 'CREPORTS',
      threadTs: stamp(1),
      messageTs: stamp(n),
      senderId: 'UMAYA',
      sender: 'human',
      eventId: 'Ev' + n,
      observed: 'direct',
      historyContext: [],
      text,
      ...changes,
    }
    await app.agent.slackInbox.receive(mention)
    await sim.advance(0)
    return app.store.list('slackRequest').find((row) => row.eventId === mention.eventId)!
  }
  const ref = ({ id }: { id: string }) => ({ kind: 'slack', id }) as const
  async function inspect(item: { id: string }) {
    const result = await app.read('intake', intakeResult, { focus: ref(item) })
    assert.equal(result.view, 'source')
    assert.doesNotMatch(
      JSON.stringify(result),
      /fingerprint|excerpt|followupContext|HISTORY_ONLY|LEGACY_INPUT|HIDDEN_TEXT/,
    )
    return result.detail
  }
  const first = history(1, 'Check CashMine settlement totals')
  const next = history(2, 'Limit the report to December')
  const outside = history(3, 'Compare the HISTORY_ONLY rows')
  const root = await arrive(1, first.text)
  const reply = await arrive(2, next.text, { historyContext: [first] })
  const selected = await arrive(4, 'Which dates changed?', {
    historyContext: [first, next, outside],
  })
  assert.match(prompts.at(-1)!, /HISTORY_ONLY/)
  const sources = [
    {
      kind: 'receipt',
      ref: ref(root),
      role: 'root',
      position: 1,
      at: Number(first.messageTs) * 1000,
    },
    {
      kind: 'receipt',
      ref: ref(reply),
      role: 'reply',
      position: 2,
      at: Number(next.messageTs) * 1000,
    },
    { kind: 'history' },
  ]
  const saved = {
    decision: 'continue',
    reason: 'thread',
    project: 'cashmine',
    projectSource: 'context',
    context: sources,
  }
  assert.deepEqual((await inspect(root))?.routing, {
    decision: 'create',
    reason: 'root',
    project: 'cashmine',
    projectSource: 'message',
    context: [],
  })
  const result = await inspect(selected)
  assert.deepEqual(result?.work, ref(root))
  assert.deepEqual(result.routing, saved)
  assert.deepEqual(
    result.context.entries.map((row) => row.relation),
    ['start', 'continued', 'continued'],
  )
  await app.restart()
  assert.deepEqual((await inspect(selected))?.routing, saved)
  sim.step(
    'The selected reply identifies its own project source and only the exact admitted context',
  )

  const other = await arrive(5, 'What about the fees?', { senderId: 'ULEE' })
  assert.deepEqual((await inspect(other))?.routing, {
    decision: 'continue',
    reason: 'thread',
    context: [],
  })
  const held = await arrive(6, 'What about the totals?')
  assert.deepEqual((await inspect(held))?.routing, {
    decision: 'hold',
    reason: 'unavailable',
    context: [],
  })
  const split = await arrive(7, 'New work: investigate FillX quotes')
  assert.deepEqual((await inspect(split))?.routing, {
    decision: 'split',
    reason: 'explicit',
    project: 'fillx',
    projectSource: 'message',
    context: [],
  })
  await arrive(3, 'A late receipt at the same timestamp', { senderId: 'ULEE' })
  assert.deepEqual((await inspect(selected))?.routing, saved)
  sim.step(
    'A later receipt cannot claim a historical observation and nearby authors inherit no context',
  )

  const unavailable = { ...saved, context: [sources[0], { kind: 'unavailable' }, sources[2]] }
  for (const changes of [
    { channelId: 'COTHER' },
    { senderId: 'ULEE' },
    { messageTs: stamp(9) },
    { routing: { ...reply.routing!, workId: split.id } },
    { ownerId: 'UOTHER', text: 'HIDDEN_TEXT' },
  ]) {
    app.store.commit(null, { type: 'slack.decided', slackRequest: { ...reply, ...changes } })
    const detail = await inspect(selected)
    assert.deepEqual(detail?.routing, unavailable)
    if (changes.ownerId) {
      assert.equal(await inspect(reply), null)
      assert.ok(!JSON.stringify(detail).includes(reply.id))
    }
  }
  app.store.commit(null, { type: 'slack.decided', slackRequest: reply })
  assert.deepEqual((await inspect(selected))?.routing, saved)
  app.store.commit(null, {
    type: 'slack.decided',
    slackRequest: { ...root, ownerId: 'UOTHER', text: 'HIDDEN_TEXT' },
  })
  const orphan = await inspect(selected)
  assert.deepEqual(orphan?.routing, {
    ...saved,
    workUnavailable: true,
    context: [{ kind: 'unavailable' }, { ...sources[1], position: 1 }, sources[2]],
  })
  assert.ok(!JSON.stringify(orphan).includes(root.id))
  assert.equal(
    orphan.context.entries.find((row) => row.ref.id === selected.id)?.relation,
    undefined,
  )
  app.store.commit(null, { type: 'slack.decided', slackRequest: root })
  slack.ownerId = 'UOTHER'
  assert.equal(await inspect(selected), null)
  slack.ownerId = 'UOWNER'
  assert.deepEqual((await inspect(selected))?.routing, saved)
  sim.step('Links fail closed across changed sender, timestamp, channel, assignment and account')

  const limited = await arrive(13, 'Which entry changed?', {
    threadTs: stamp(11),
    historyContext: [history(11, 'A'.repeat(2200)), history(12, 'B'.repeat(2200))],
  })
  assert.deepEqual((await inspect(limited))?.routing, {
    decision: 'hold',
    reason: 'context-limit',
    context: [],
  })
  const legacy = await arrive(21, 'What changed?', {
    threadTs: stamp(21),
    historyContext: undefined,
    followupContext: 'LEGACY_INPUT',
  })
  assert.deepEqual((await inspect(legacy))?.routing, {
    decision: 'create',
    reason: 'root',
    context: [{ kind: 'history' }],
  })
  app.store.commit(null, { type: 'slack.decided', slackRequest: { ...legacy, routing: undefined } })
  const old = await inspect(legacy)
  assert.deepEqual(old?.routing, { decision: 'unknown' })
  assert.equal(old.context.entries[0]?.relation, undefined)
  sim.step('Overlong context, older history inputs and missing decisions stay distinct')

  const threadTs = stamp(31)
  const earlier = await arrive(31, first.text, { threadTs })
  for (let n = 32; n < 43; n++) {
    await arrive(n, 'Another participant', { threadTs, senderId: 'ULEE', reviewOnly: true })
  }
  const latest = await arrive(43, 'Any update?', {
    threadTs,
    historyContext: [history(31, first.text)],
  })
  const page = await inspect(latest)
  assert.ok(page && page.context.start > 0)
  assert.ok(!page.context.entries.some((row) => row.ref.id === earlier.id))
  assert.deepEqual(page.routing, {
    ...saved,
    context: [{ ...sources[0], ref: ref(earlier), at: Number(threadTs) * 1000 }],
  })
  assert.deepEqual((await inspect(earlier))?.item.ref, ref(earlier))
  sim.step('A context link can reach an earlier receipt outside the current conversation page')
})
