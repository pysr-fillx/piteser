import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Agent, Store, type Models } from '@piteser/agent'
import { botLabel, proposal, suggestSpecialists, type ChatContext } from '@piteser/core'

const route = { provider: 'cod', model: 'local' } as const
const cash = 'cashmine-engineer'
const maintainer = 'cashmine-maintainer'
const fill = 'fillx-engineer'
const ask = (runId: string, botId = 'piteser') => ({
  runId,
  threadId: runId,
  prompt: 'Check the deployment',
  botId,
  ...route,
})
const noop = () => {}
const fixture = (store: Store, output = 'Done', projects = true) => {
  const calls: ChatContext[] = []
  const reads: string[] = []
  const models: Models = {
    providers: () => [
      { id: 'cod', label: 'Local', available: true, models: ['local'], defaultModel: 'local' },
    ],
    async *generate(input) {
      calls.push(input)
      yield output
    },
  }
  const agent = new Agent(store, models, {
    connections: [],
    lookup: async () => assert.fail('Unexpected external lookup'),
    ...(projects
      ? {
          specialists: {
            scopes: { [cash]: { repos: ['demo/example'], aws: false } },
            read: async (id: string) => {
              reads.push(id)
              return 'Private evidence'
            },
          },
        }
      : {}),
  })
  return { agent, calls, reads }
}

test('a team upgrade preserves owner changes, name collisions and deletions on restart', async (t) => {
  const path = mkdtempSync(join(tmpdir(), 'piteser-upgrade-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  const old = fixture(new Store(path), 'Done', false).agent
  await old.dispatch(
    'add',
    { type: 'bot.create', name: 'cashmine-maintainer', role: 'Personal', ...route },
    'web',
  )
  await old.close()
  const upgraded = fixture(new Store(path)).agent
  const bots = upgraded.snapshot().bots
  const engineer = bots.find((b) => b.id === cash)!
  assert.match(engineer.role, /StartSession.*Reuse your own live session/)
  assert.equal(botLabel(engineer), 'CashMine Engineer')
  assert.equal(
    bots.some((b) => b.id === maintainer),
    false,
  )
  assert.deepEqual(
    suggestSpecialists(bots, 'CashMine with FillX').map((b) => b.id),
    [cash, fill],
  )
  assert.deepEqual(
    suggestSpecialists(bots, 'Calendar review').map((b) => b.id),
    ['planner', 'reviewer'],
  )
  await upgraded.dispatch(
    'edit',
    { ...engineer, type: 'bot.update', name: 'Engineer', role: 'Owner role' },
    'web',
  )
  await upgraded.dispatch('remove', { type: 'bot.delete', id: fill }, 'web')
  await upgraded.close()
  const restarted = fixture(new Store(path)).agent
  t.after(() => restarted.close())
  assert.equal(restarted.store.read('bot', cash)?.role, 'Owner role')
  assert.equal(restarted.store.read('bot', fill), undefined)
  const userBot = restarted.snapshot().bots.find((b) => b.role === 'Personal')!
  assert.equal(restarted.snapshot().specialistScopes?.[userBot.id], undefined)
})

test('only trusted project specialists can receive evidence on private chats and web tasks', async (t) => {
  const store = new Store(':memory:')
  const { agent, calls, reads } = fixture(store)
  t.after(() => agent.close())
  await agent.run(ask('first', cash), 'web', noop, undefined, 'paired')
  assert.equal(calls[0]?.projectContext, 'Private evidence')
  assert.equal(calls[0]?.projectQuery, undefined)
  assert.doesNotMatch(JSON.stringify(store.read('thread', 'first')), /Private evidence/)
  await agent.run(ask('general', 'planner'), 'web', noop, undefined, 'paired')
  await agent.run(ask('owner'), 'web', noop, undefined, 'paired')
  const task = { type: 'task.delegate', title: 'Look into AWS', botId: cash } as const
  await agent.dispatch('channel', task, 'slack')
  assert.equal(calls.at(-1)?.projectContext, undefined)
  const reported = Promise.withResolvers<void>()
  const detach = store.subscribe((e) => {
    if (e.type === 'task.reported') reported.resolve()
  })
  await agent.dispatch('private', task, 'web', 'paired')
  await reported.promise
  detach()
  assert.equal(calls.at(-1)?.projectContext, 'Private evidence')
  assert.deepEqual(reads, [cash, cash])
})

test('a coordinator proposal is an editable draft only, with validated team IDs', async (t) => {
  const brief = {
    kind: 'board',
    specialistIds: [cash, maintainer],
    title: 'Deployment',
    body: 'Find the job.',
  }
  assert.equal(proposal.safeParse({ ...brief, specialistIds: [cash, cash] }).success, false)
  assert.equal(proposal.safeParse({ ...brief, provider: 'cod' }).success, false)
  const { agent, reads } = fixture(new Store(':memory:'), JSON.stringify({ piteser: brief }))
  t.after(() => agent.close())
  const turn = await agent.run(ask('request'), 'web', noop, undefined, 'paired')
  assert.deepEqual(turn.boardDraft?.specialistIds, brief.specialistIds)
  assert.equal(turn.approvalId, undefined)
  assert.equal(turn.memoryReviewable, false)
  assert.match(turn.reply, /CashMine Engineer and CashMine Maintainer/)
  const external = await agent.run(ask('channel'), 'slack', noop)
  assert.equal(external.boardDraft, undefined)
  assert.doesNotMatch(external.reply, /Find the job/)
  await agent.dispatch('remove', { type: 'bot.delete', id: cash }, 'web')
  const stale = await agent.run(ask('missing'), 'web', noop, undefined, 'paired')
  assert.equal(stale.boardDraft, undefined)
  assert.match(stale.reply, /unavailable/)
  assert.deepEqual(reads, [])
  assert.deepEqual(agent.snapshot().discussions, [])
})
