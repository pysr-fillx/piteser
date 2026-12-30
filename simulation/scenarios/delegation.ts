import assert from 'node:assert/strict'
import type { SlackMention } from '@piteser/core'
import { workResult } from '@piteser/core/operations/work'
import { intakeResult } from '@piteser/core/operations/intake'
import { scenario } from '../harness.ts'

export default scenario('delegation', async (sim) => {
  const account = { teamId: 'TTASKS', appId: 'AOPS', ownerId: 'UOWNER' }
  const native = String(sim.now() / 1000)
  const root = native + '.000000001'
  const grants: boolean[] = []
  let sends = 0
  const app = await sim.boot({
    slack: {
      ...account,
      async send() {
        sends++
        return 'sent'
      },
    },
    decisions: true,
    autoBoard: true,
    services: {
      connections: [],
      async lookup() {
        throw new Error('Unexpected provider lookup')
      },
      specialists: {
        scopes: {
          'cashmine-maintainer': { repos: [], aws: false, github: true, privateResearch: true },
        },
        async read(_bot, _text, _signal, allowAws, _record, mode) {
          grants.push(!!mode || !!allowAws)
          return 'Local sample'
        },
      },
    },
    models: {
      providers: () => [
        { id: 'cod', label: 'Codex', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate(input) {
        if (input.slackDecision) yield '{"intent":"investigate"}'
        else {
          assert.equal(input.maintainerAccess, undefined)
          assert.equal(input.allowAws, undefined)
          yield 'Private test findings.'
        }
      },
    },
  })
  async function arrive(n: number, text: string, senderId = 'UMAYA') {
    const event: SlackMention = {
      teamId: account.teamId,
      appId: account.appId,
      channelId: 'CTEAM',
      ...(n >= 7 ? { channelLabel: 'cashmine-support' } : {}),
      threadTs: root,
      messageTs: native + '.' + String(n).padStart(9, '0'),
      eventId: 'E' + n,
      sender: 'human',
      senderId,
      text,
    }
    const complete = Promise.withResolvers<string>()
    const detach = app.store.subscribe((notice) => {
      if (
        ['discussion.completed', 'discussion.failed', 'slack.delegation_skipped'].includes(
          notice.type,
        )
      )
        complete.resolve(notice.type)
    })
    grants.length = 0
    try {
      await app.agent.slackInbox.receive(event)
      assert.equal(await complete.promise, 'discussion.completed')
    } finally {
      detach()
    }
    const source = app.agent.snapshot().slackRequests!.find((r) => r.messageTs === event.messageTs)!
    const brief = app.store.read('discussion', 'brief-' + source.id)!
    const ref = { kind: 'slack' as const, id: source.id }
    const [item] = (await app.read('work', workResult, { lookup: ref })).items
    assert.ok(item)
    const arrival = await app.read('intake', intakeResult, { focus: ref })
    assert.equal(arrival.view, 'source')
    assert.equal(arrival.detail?.work?.id, item.id)
    sim.step('Private assignment', {
      n,
      team: brief.run?.delegation?.specialists.map((s) => s.id),
      grants: [...grants],
    })
    return { item, brief, ref }
  }
  const first = await arrive(1, 'Which CashMine members have a pending referral?')
  assert.equal(first.item.project, 'cashmine')
  assert.ok(grants.some(Boolean), 'The explicit project must exercise the configured scope')
  await app.restart()
  const second = await arrive(
    2,
    sim.choose(['Any update on the numbers?', 'Could you also check the date range?']),
  )
  assert.equal(first.item.id, second.item.id)
  assert.match(second.brief.body, /Earlier request.*\nWhich CashMine/)
  assert.doesNotMatch(second.brief.body, /Private test findings/)
  assert.ok(
    second.brief.run?.delegation?.specialists.some((person) => person.id === 'cashmine-engineer'),
  )
  assert.ok(grants.length > 0 && grants.every((granted) => !granted))
  const unrelated = await arrive(3, 'Could you check another number?', 'UNINA')
  assert.doesNotMatch(unrelated.brief.body, /Earlier request|CashMine/)
  const moved = await arrive(4, 'Where does FillX collect its swap fees?')
  assert.notEqual(moved.item.id, first.item.id)
  assert.equal(moved.item.project, 'fillx')
  assert.doesNotMatch(moved.brief.body, /Earlier request|CashMine/)
  const separate = await arrive(5, 'Separate question about the weekly digest')
  assert.equal(separate.item.id, separate.ref.id)
  assert.doesNotMatch(separate.brief.body, /Earlier request|FillX|CashMine/)
  const continued = await arrive(6, 'Which day was late?')
  assert.equal(continued.item.id, separate.ref.id)
  assert.match(continued.brief.body, /weekly digest/)
  assert.doesNotMatch(continued.brief.body, /FillX|CashMine/)
  assert.equal(sends, 0)
  const work = await app.read('work', workResult)
  assert.equal(work.total, 3)
  sim.step('Six native messages led to three outcomes. A past request conveyed no permission.', {
    sends,
  })
  const byRoom = await arrive(7, 'New work: Which members are still waiting for a payout?')
  assert.equal(byRoom.item.project, 'cashmine')
  await app.restart()
  const switched = await arrive(8, 'Are FillX swaps available on mobile?')
  assert.equal(switched.item.project, 'fillx')
  assert.notEqual(switched.item.id, byRoom.item.id)
  assert.doesNotMatch(switched.brief.body, /Earlier request|payout/)
  const replayed = await arrive(9, 'Which markets support it?')
  assert.match(replayed.brief.body, /Earlier request.*\nAre FillX/)
  assert.doesNotMatch(replayed.brief.body, /payout/)
  assert.equal(switched.item.id, replayed.item.id)
  assert.equal(sends, 0)
  sim.step(
    'A new explicit subject split from the previously assigned channel project after restart',
  )
})
