import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Agent, Store } from '@piteser/agent'
import { command, type Ask, type ChatContext, type Command, type FollowUp } from '@piteser/core'

const request = {
  threadId: 'private',
  runId: 'first',
  prompt: 'First message',
  provider: 'cod',
  model: 'chosen',
} as const
const queue = {
  type: 'followUp.queue',
  id: request.threadId,
  after: request.runId,
  prompt: 'Private second message',
} as const
const ignore = () => {}
function setup(t: TestContext, dir = ':memory:') {
  const gate = Promise.withResolvers<string>()
  const calls: ChatContext[] = []
  const providers = [
    {
      id: 'cod' as const,
      label: 'Existing model',
      available: true,
      models: ['default', 'chosen'],
      defaultModel: 'default',
    },
  ]
  const agent = new Agent(
    new Store(dir),
    {
      providers: () => providers,
      async *generate(context) {
        calls.push(context)
        if (context.runId === request.runId) yield await gate.promise
        else
          yield context.prompt === 'request a task'
            ? JSON.stringify({ piteser: { kind: 'task', title: 'Review me' } })
            : 'Second reply'
      },
    },
    { connections: [], lookup: async () => assert.fail('No external lookups') },
  )
  t.after(async () => {
    gate.resolve('Done')
    if (agent.store.db.isOpen) await agent.close()
  })
  const run = (changes: Partial<Ask> = {}) =>
    agent.run({ ...request, ...changes }, 'web', ignore, undefined, 'phone')
  const owner = (input: Command) => agent.dispatch(randomUUID(), input, 'web', 'laptop')
  const pending = () => agent.snapshot().followUps![0]!
  const retry = (item: FollowUp, projectVersion?: string) =>
    owner({
      type: 'followUp.retry',
      id: item.id,
      revision: item.revision,
      expectedBot: agent.store.read('bot', item.botId)!,
      projectVersion,
    })
  return { agent, gate, run, owner, calls, pending, retry, providers }
}

test('one paired follow-up inherits the running route and commits the winning edit exactly once', async (t) => {
  const { agent, gate, run, owner, calls, pending } = setup(t)
  const first = run({ botId: 'planner', project: 'fanvo', projectVersion: 'initial' })
  await assert.rejects(agent.dispatch('outside', queue, 'slack', 'phone'), { status: 403 })
  await assert.rejects(agent.dispatch('unpaired', queue, 'web'), { status: 403 })
  await assert.rejects(owner({ ...queue, after: 'other' }), { status: 409 })
  assert.equal(command.safeParse({ ...queue, attachmentIds: ['file'] }).success, false)
  assert.equal(command.safeParse({ ...queue, provider: 'claude' }).success, false)
  await owner(queue)
  await assert.rejects(owner(queue), { status: 409 })
  assert.equal(calls.length, 1)
  const { id, revision } = pending()
  assert.doesNotMatch(JSON.stringify(pending()), /laptop|phone/)
  assert.deepEqual(agent.searchHistory({ query: 'Private second' }).hits, [])
  const edit = { type: 'followUp.edit', id, revision, prompt: 'Final queued text' } as const
  await agent.dispatch('edit', edit, 'web', 'phone')
  await assert.rejects(owner(edit), { status: 409 })
  await assert.rejects(owner({ type: 'followUp.cancel', id, revision }), { status: 409 })
  const started = Promise.withResolvers<void>()
  agent.store.subscribe(({ type }) => {
    if (type === 'followUp.started') {
      assert.equal(agent.store.read('followUp', id), undefined)
      assert.equal(agent.store.read('thread', id)?.turns.at(-1)?.prompt, edit.prompt)
      started.resolve()
    }
  })
  gate.resolve('Initial reply')
  await first
  await started.promise
  assert.equal(calls.length, 2)
  assert.equal(calls[1]!.bot?.id, 'planner')
  assert.equal(calls[1]!.projectBrief?.name, 'Fanvo')
  assert.deepEqual(calls[1]!.selection, { provider: 'cod', model: 'chosen' })
  assert.equal(calls[1]!.prompt, edit.prompt)
  assert.deepEqual(calls[1]!.history, [{ prompt: request.prompt, reply: 'Initial reply' }])
  assert.deepEqual(agent.snapshot().followUps, [])
  await assert.rejects(owner(queue), { status: 409 })
  assert.doesNotMatch(
    JSON.stringify(agent.store.db.prepare('SELECT * FROM events').all()),
    /Private second|Final queued|laptop/,
  )
})

test('cancelling a queued prompt removes it before the first answer, and channel chats cannot queue', async (t) => {
  const { agent, gate, run, owner, calls, pending } = setup(t)
  const first = run()
  await owner(queue)
  const { id, revision } = pending()
  await owner({ type: 'followUp.cancel', id, revision })
  assert.deepEqual(agent.snapshot().followUps, [])
  gate.resolve('Done')
  await first
  assert.equal(calls.length, 1)
  const channel = agent.run({ ...request, threadId: 'channel' }, 'telegram', ignore)
  await assert.rejects(owner({ ...queue, id: 'channel' }), { status: 409 })
  await channel
})

test('a stop, failure, approval, question, revoked device, unavailable model or changed recipient holds the text', async (t) => {
  for (const reason of [
    'stopped',
    'failed',
    'approval',
    'question',
    'permission',
    'model',
    'bot',
  ] as const) {
    await t.test(reason, async (t) => {
      const { agent, gate, run, owner, calls, pending, retry, providers } = setup(t)
      const first = run()
      let active = true
      await agent.dispatch('queue', queue, 'web', 'phone', () => active)
      const queued = pending()
      if (reason === 'stopped') await owner({ type: 'run.cancel', id: request.runId })
      if (reason === 'permission') active = false
      if (reason === 'model') providers[0]!.models = ['default']
      if (reason === 'bot')
        await owner({
          ...agent.store.read('bot', 'piteser')!,
          type: 'bot.update',
          role: 'Different instructions',
        })
      if (reason === 'failed') gate.reject(new Error('Synthetic outage'))
      else if (reason === 'approval')
        gate.resolve(JSON.stringify({ piteser: { kind: 'task', title: 'Review' } }))
      else if (reason === 'question')
        gate.resolve(
          JSON.stringify({
            piteser: {
              kind: 'clarify',
              title: 'Delivery',
              body: 'Check delivery',
              finish: 'Give a report',
              question: 'Which day?',
              specialistIds: ['planner'],
            },
          }),
        )
      else gate.resolve('First reply')
      if (reason === 'failed' || reason === 'stopped') await assert.rejects(first)
      else await first
      assert.equal(calls.length, 1)
      assert.equal(
        pending().held,
        reason === 'approval' || reason === 'question' ? 'review' : reason,
      )
      assert.notEqual(pending().revision, queued.revision)
      await assert.rejects(retry(queued), { status: 409 })
      if (reason === 'model') await assert.rejects(retry(pending()), { status: 409 })
      if (reason === 'approval') assert.equal(agent.snapshot().approvals[0]!.status, 'pending')
      if (reason === 'question') assert.equal(agent.snapshot().questions!.length, 1)
      await owner({ type: 'thread.delete', id: request.threadId })
      assert.deepEqual(agent.snapshot().followUps, [])
    })
  }
})

test('a changed project requires explicit retry against the reviewed version, with no automatic approval', async (t) => {
  const { agent, gate, run, owner, calls, pending, retry } = setup(t)
  const first = run({ project: 'fanvo', projectVersion: 'initial' })
  await owner({ ...queue, prompt: 'request a task' })
  await owner({
    type: 'project.update',
    id: 'fanvo',
    expectedVersion: 'initial',
    brief: 'Current brief',
    generalists: [],
  })
  gate.resolve('Done')
  await first
  const held = pending()
  assert.equal(held.held, 'project')
  await assert.rejects(retry(held, 'initial'), { status: 409 })
  const version = agent.snapshot().projects![0]!.version
  const done = Promise.withResolvers<void>()
  agent.store.subscribe(({ type }) => {
    if (type === 'approval.requested') done.resolve()
  })
  await retry(held, version)
  await done.promise
  await assert.rejects(retry(held, version), { status: 409 })
  assert.equal(calls.length, 2)
  assert.equal(calls[1]!.projectBrief?.brief, 'Current brief')
  assert.equal(agent.snapshot().approvals[0]!.status, 'pending')
  assert.deepEqual(agent.snapshot().tasks, [])
})

test('a restart holds interrupted queued text until the owner edits and explicitly retries', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'piteser-queue-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  // Simulate termination after the queue commit but before the prior run ends.
  const store = new Store(dir)
  store.commit('web:first', {
    type: 'run.started',
    thread: {
      id: queue.id,
      title: 'Private chat',
      source: 'web',
      running: true,
      updatedAt: 1,
      turns: [{ ...request, id: request.runId, reply: '', status: 'running', createdAt: 1 }],
    },
  })
  store.commit('web:queue', {
    type: 'followUp.queued',
    followUp: {
      id: queue.id,
      revision: randomUUID(),
      prompt: queue.prompt,
      after: queue.after,
      provider: request.provider,
      model: request.model,
      botId: 'piteser',
      botName: 'Piteser',
    },
  })
  store.close()
  const { agent, calls, pending, owner, retry } = setup(t, dir)
  const item = pending()
  assert.equal(item.held, 'restart')
  assert.equal(calls.length, 0)
  await owner({
    type: 'followUp.edit',
    id: item.id,
    revision: item.revision,
    prompt: 'Updated after restart',
  })
  assert.equal(pending().held, 'restart')
  await retry(pending())
  assert.equal(calls[0]!.prompt, 'Updated after restart')
  assert.deepEqual(agent.snapshot().followUps, [])
})
