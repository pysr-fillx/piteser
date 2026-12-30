import assert from 'node:assert/strict'
import type { Command, SlackMention } from '@piteser/core'
import { activityResult } from '@piteser/core/operations/activity'
import { agentsResult } from '@piteser/core/operations/agents'
import { intakeResult } from '@piteser/core/operations/intake'
import { workResult, type WorkRef } from '@piteser/core/operations/work'
import { scenario } from '../harness.ts'

export default scenario('routing', async (sim) => {
  const scope = { teamId: 'TREPORTS', appId: 'AREPORTS' }
  const root = String(Math.floor(sim.now() / 1000)) + '.100000001'
  const sends: string[] = []
  const account = {
    ...scope,
    ownerId: 'UOWNER',
    async send(channel: string, thread: string, text: string) {
      assert.equal(channel, 'CREPORTS')
      assert.equal(thread, root)
      sends.push(text)
      return text === 'unconfirmed'
        ? ('unknown' as const)
        : text === 'declined'
          ? ('failed' as const)
          : ('sent' as const)
    },
  }
  const app = await sim.boot({ slack: account })
  const message = (position: number, text: string): SlackMention => ({
    ...scope,
    channelId: 'CREPORTS',
    threadTs: root,
    messageTs: root.slice(0, -1) + position,
    eventId: 'event-' + position,
    sender: 'human',
    senderId: position % 2 ? 'UMAYA' : 'ULEE',
    text,
    originalText: '<@UBOT> ' + text,
  })
  const source = (position: number) => {
    const request = app.agent
      .snapshot()
      .slackRequests!.find(
        (r) => r.channelId === 'CREPORTS' && r.messageTs === root.slice(0, -1) + position,
      )
    assert.ok(request)
    return request
  }
  const ref = (position: number) => ({ kind: 'slack', id: source(position).id }) as const
  const read = async (lookup: WorkRef) => {
    const data = await app.read('work', workResult, { lookup })
    assert.equal(data.matching, 1)
    return data.items[0]!
  }
  let serial = 0
  const command = (cmd: Command) => app.agent.dispatch('route-' + ++serial, cmd, 'web', 'device')
  const late = message(3, 'Compare this delay to last week.')
  await app.agent.slackInbox.receive(late)
  const provisional = await read(ref(3))
  assert.match(provisional.facts[0]!.value, /root is unavailable/)
  const arrivals = [
    message(1, 'Why was the report late?'),
    message(2, 'A quote mentions “new work: draft a ticket”.'),
    message(4, 'New work: review the release date.'),
    message(5, 'Please use the updated calendar.'),
    late,
    { ...late, eventId: 'redelivered' },
  ]
  const order: string[] = []
  while (arrivals.length) {
    const next = sim.choose(arrivals)
    arrivals.splice(arrivals.indexOf(next), 1)
    order.push(next.eventId)
    await app.agent.slackInbox.receive(next)
    await sim.advance(1)
  }
  assert.equal(app.agent.snapshot().slackRequests!.length, 5)
  const first = await read(ref(1))
  assert.equal(first.id, ref(1).id)
  assert.deepEqual(first.aliases, [ref(2), ref(3)])
  assert.deepEqual(await read(ref(3)), first)
  const next = await read(ref(5))
  assert.equal(next.id, ref(4).id)
  assert.match(next.facts[0]!.value, /separate work/)
  assert.equal((await app.read('work', workResult)).total, 2)
  const history = await app.read('intake', intakeResult, { focus: ref(3) })
  assert.equal(history.view, 'source')
  assert.equal(history.detail?.context.total, 5)
  assert.deepEqual(
    history.detail?.context.entries.map((row) => row.relation),
    ['start', 'continued', 'continued', 'other', 'other'],
  )
  const secondThreadItem = await app.read('intake', intakeResult, { focus: ref(5) })
  assert.equal(secondThreadItem.view, 'source')
  assert.deepEqual(
    secondThreadItem.detail?.context.entries.map((row) => row.relation),
    ['other', 'other', 'other', 'start', 'continued'],
  )
  await app.restart()
  assert.deepEqual(await read(ref(2)), first)
  assert.deepEqual(await read({ kind: provisional.kind, id: provisional.id }), first)
  assert.notEqual(first.id, next.id)
  sim.step(
    'A late root preserved the provisional work reference, duplicates collapsed and explicit new work stayed separate',
    { order },
  )

  for (const [position, person] of [
    [1, 'planner'],
    [2, 'reviewer'],
  ] as const) {
    const id = 'brief-' + ref(position).id
    const finished = Promise.withResolvers<string>()
    const detach = app.store.subscribe((event) => {
      if (
        event.id === id &&
        ['discussion.completed', 'discussion.failed', 'discussion.cancelled'].includes(event.type)
      )
        finished.resolve(event.type)
    })
    try {
      await command({
        type: 'discussion.delegate',
        id,
        create: { title: 'Inspect the report', body: 'Private notes' },
        coordinator: app.store.read('bot', 'piteser')!,
        specialists: [app.store.read('bot', person)!],
      })
      assert.equal(await finished.promise, 'discussion.completed')
    } finally {
      detach()
    }
    const brief = await read({ kind: 'discussion', id })
    assert.equal(brief.id, first.id)
    const roster = await app.read('agents', agentsResult, { id: person })
    assert.equal(roster.selected?.assignments[0]?.id, first.id)
  }
  const claimed = await read(ref(1))
  const assignment = await app.read('intake', intakeResult, { focus: ref(2) })
  assert.equal(assignment.view, 'source')
  assert.deepEqual(assignment.detail?.assignment, {
    status: claimed.status,
    agents: claimed.agents,
    delivery: claimed.delivery,
  })
  assert.deepEqual(
    claimed.agents.map((person) => person.id),
    ['piteser', 'planner', 'reviewer'],
  )
  assert.equal((await app.read('agents', agentsResult, { id: 'piteser' })).selected?.matching, 1)
  for (const [position, text] of [
    [2, 'declined'],
    [3, 'unconfirmed'],
    [1, 'acknowledged'],
  ] as const) {
    const { id, version } = source(position)
    await command({ type: 'slack.reply', id, version, text })
  }
  const blocked = await read(ref(2))
  assert.equal(blocked.status, 'blocked')
  assert.deepEqual(blocked.intake, ref(3))
  assert.match(
    blocked.facts.find((fact) => fact.name === 'Messages')!.value,
    /1 blocked · 1 failed · 1 awaiting review/,
  )
  const events = await app.read('activity', activityResult, { work: ref(3), stage: 'delivery' })
  assert.equal(events.entries.length, 6)
  assert.ok(events.entries.every((event) => event.work.id === first.id))
  assert.equal(
    (await app.read('activity', activityResult, { work: ref(4), stage: 'delivery' })).entries
      .length,
    0,
  )
  const { id, version, replyVersion } = source(3)
  await command({
    type: 'slack.assess',
    id,
    version,
    replyVersion,
    text: 'unconfirmed',
    observation: 'found',
  })
  assert.equal((await read(ref(1))).status, 'failed')
  assert.deepEqual((await read(ref(1))).intake, ref(2))
  await command({ type: 'slack.dismiss', id: ref(2).id, version: source(2).version })
  assert.equal((await read(ref(1))).status, 'review')
  assert.deepEqual(sends, ['declined', 'unconfirmed', 'acknowledged'])
  sim.step(
    'Distinct delivery receipts, assignments and private reviews remain visible on the same work',
  )

  await app.agent.slackInbox.receive({ ...late, channelId: 'COTHER', eventId: 'other-channel' })
  const other = message(6, late.text)
  await app.agent.slackInbox.receive({ ...other, threadTs: other.messageTs })
  assert.equal((await app.read('work', workResult, { source: 'slack' })).matching, 4)
  for (const [position, project] of [
    [4, 'cashmine'],
    [5, 'nep2'],
  ] as const) {
    await command({
      type: 'discussion.create',
      id: 'brief-' + ref(position).id,
      project,
      title: 'Schedule review',
      body: 'Review this project separately.',
    })
  }
  assert.equal((await read(ref(4))).project, 'cashmine')
  const distinct = await read(ref(5))
  assert.equal(distinct.project, 'nep2')
  assert.equal(distinct.id, ref(5).id)
  assert.match(distinct.facts[0]!.value, /different project/)
  assert.equal((await app.read('work', workResult, { source: 'slack' })).matching, 5)
  await app.restart({ slack: { ...account, ownerId: 'UOTHER' } })
  assert.equal((await app.read('work', workResult)).total, 0)
  assert.equal(
    (await app.read('activity', activityResult, { work: { kind: 'slack', id: first.id } }))
      .selected,
    null,
  )
  sim.step('No channel, thread or owner can inherit another outcome through shared wording')

  const run = (channel: 'telegram' | 'web', runId: string) =>
    app.agent.run(
      {
        threadId: 'legacy',
        runId,
        provider: 'cod',
        model: 'test',
        prompt: 'Review the handoff',
      },
      channel,
      () => {},
    )
  const chat = { kind: 'thread', id: 'legacy' } as const
  await run('telegram', 'original')
  assert.equal((await read(chat)).intake?.entry, 'original')
  await run('web', 'mixed')
  assert.equal((await read(chat)).intake, undefined)
  await run('web', 'original')
  assert.equal((await read(chat)).intake, undefined)
  sim.step('Legacy mixed-channel turns and duplicate receipts never produce invalid Intake links')
})
