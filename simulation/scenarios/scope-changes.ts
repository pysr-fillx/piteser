import assert from 'node:assert/strict'
import type { ChatContext } from '@piteser/core'
import { createChannelHandler } from '../../apps/bot/src/channels/handler.ts'
import { scenario } from '../harness.ts'

// Binding can change without any journal revision. Swap it synchronously
// after the start, claim and handoff to exercise the exact execution window.
export default scenario('scope-changes', async (sim) => {
  const first = 'UOWNER'
  const second = 'UOTHER'
  const slack = {
    appId: 'AAPP',
    teamId: 'TTEAM',
    ownerId: first,
    send: () => assert.fail('No channel delivery expected'),
  }
  const calls: ChatContext[] = []
  const app = await sim.boot({
    slack,
    services: {
      connections: [],
      lookup: () => {
        lookups++
        return Promise.resolve([])
      },
    },
    models: {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate(input) {
        calls.push(input)
        if (input.prompt === 'Change mid-call') slack.ownerId = second
        yield 'Response for ' + input.tasks.join(', ')
      },
    },
  })
  let lookups = 0
  let sequence = 0
  const channel = createChannelHandler(app.agent)
  function dm(text: string) {
    return channel({
      source: 'slack',
      account: [slack.teamId, slack.appId, slack.ownerId],
      conversation: ['DPRIVATE', 'main'],
      deliveryId: 'dm-' + ++sequence,
      text,
    })
  }
  async function switchOn(type: string, work: () => Promise<void>) {
    const detach = app.store.subscribe((notice) => {
      if (notice.type === type) slack.ownerId = second
    })
    try {
      await work()
      await sim.advance(0)
      assert.equal(slack.ownerId, second)
    } finally {
      detach()
      slack.ownerId = first
    }
  }
  await dm('ask Private A')
  const original = app.agent.snapshot().threads[0]!
  slack.ownerId = second
  await dm('task Private B')
  slack.ownerId = first
  calls.length = 0
  await switchOn('run.started', async () => {
    assert.equal(await dm('ask Follow up on A'), null)
  })
  assert.equal(calls.length, 0)
  assert.equal(await dm('ask Change mid-call'), null)
  slack.ownerId = first
  const chat = app.agent.readThread(original.id)!
  assert.deepEqual(
    chat.turns.map(({ status }) => status),
    ['completed', 'cancelled', 'cancelled'],
  )
  assert.doesNotMatch(JSON.stringify([chat, calls]), /Private B/)
  assert.equal(calls.length, 1)
  sim.step('A direct run never combines context from two owners or saves an out-of-scope result')

  await dm('github Private query')
  const approval = app.agent.snapshot().approvals[0]!
  await switchOn('approval.accepted', async () => {
    assert.equal(await dm('approve ' + approval.id), null)
  })
  assert.equal(lookups, 0)
  assert.equal(app.store.read('approval', approval.id)?.status, 'failed')
  sim.step('A claimed search that loses its owner does not contact the service')

  for (const [index, type] of [
    'discussion.started',
    'discussion.turn_claimed',
    'discussion.reply_posted',
  ].entries()) {
    calls.length = 0
    const ts = '1731000000.00000' + index
    await app.agent.slackInbox.receive({
      appId: slack.appId,
      teamId: slack.teamId,
      channelId: 'CTEAM',
      threadTs: ts,
      messageTs: ts,
      eventId: 'E' + index,
      sender: 'human',
      senderId: 'UMAYA',
      text: 'Review assignment ' + index,
    })
    const request = app.store.list('slackRequest').find((item) => item.messageTs === ts)!
    const id = 'brief-' + request.id
    await switchOn(type, async () => {
      await app.send('/api/commands', {
        requestId: 'board-' + index,
        command: {
          type: 'discussion.delegate',
          id,
          create: { title: 'Review the report', body: 'Check private evidence.' },
          coordinator: app.store.read('bot', 'piteser')!,
          specialists: [app.store.read('bot', 'reviewer')!],
        },
      })
    })
    const board = app.agent.readDiscussion(id)!
    assert.equal(board.run?.status, 'cancelled')
    assert.equal(board.running, false)
    const completed = type === 'discussion.reply_posted' ? 1 : 0
    assert.equal(calls.length, completed)
    assert.equal(board.run.completed, completed)
    sim.step('No further participant receives the brief after an account switch', {
      type,
      completed,
    })
  }
  slack.ownerId = second
  await dm('ask Visit the older timeline')
  const older = app.agent.timeline().runs[0]!
  slack.ownerId = first
  for (let i = 0; i < 32; i++) await dm('ask Run ' + i)
  assert.equal(app.agent.timeline().runs.length, 30)
  slack.ownerId = second
  assert.deepEqual(await app.send('/api/timeline', {}), { runs: [older] })
  sim.step(
    'Filtering before pagination preserves an older visible call past a full page of hidden work',
  )
})
