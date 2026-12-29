import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Agent, Store } from '@piteser/agent'
import { parseInput, runInput } from '@piteser/ag-ui'
import {
  projectMembers,
  teamProject,
  type Ask,
  type ChatContext,
  type Command,
} from '@piteser/core'
import { createChannelHandler } from '../apps/bot/src/channels/handler.ts'

const route = { provider: 'cod', model: 'example' } as const
const ask: Ask = {
  ...route,
  threadId: 'room',
  runId: 'first',
  prompt: 'Review the backlog',
  project: 'fanvo',
  projectVersion: 'initial',
}
const ignore = () => {}
function setup(t: TestContext, beforeReply?: (context: ChatContext) => Promise<void>) {
  const contexts: ChatContext[] = []
  const agent = new Agent(
    new Store(':memory:'),
    {
      providers: () => [
        {
          id: 'cod',
          label: 'test',
          models: [route.model],
          defaultModel: route.model,
          available: true,
        },
      ],
      async *generate(context) {
        contexts.push(context)
        if (beforeReply) await beforeReply(context)
        yield context.prompt.startsWith('{') ? context.prompt : 'Done'
      },
    },
    { connections: [], lookup: async () => assert.fail('Unexpected search') },
  )
  t.after(() => agent.close())
  let serial = 0
  const owner = (cmd: Command) => agent.dispatch('owner-' + ++serial, cmd, 'web', 'paired')
  return { agent, contexts, owner }
}

test('project scope travels through AG-UI, binds to the room and separates tasks and memory both ways', async (t) => {
  const { agent, contexts, owner } = setup(t)
  await owner({ type: 'memory.save', text: 'Private background' })
  await owner({ type: 'task.create', title: 'Personal notes' })
  await owner({ type: 'task.create', title: 'Fanvo plan', project: 'fanvo' })
  await owner({ type: 'task.create', title: 'FillX plan', project: 'fillx' })
  await assert.rejects(agent.run(ask, 'slack', ignore), { status: 403 })
  await assert.rejects(agent.run(ask, 'web', ignore), { status: 403 })
  assert.deepEqual(parseInput(runInput(ask)), ask)
  await agent.run(ask, 'web', ignore, undefined, 'paired')
  assert.equal(agent.snapshot().threads[0]?.project, 'fanvo')
  assert.deepEqual(contexts[0]?.tasks, ['Fanvo plan'])
  assert.deepEqual(contexts[0]?.memories, [])
  assert.equal(contexts[0]?.learning, undefined)
  const personal = { ...route, threadId: 'room', runId: 'second', prompt: 'Private background' }
  await assert.rejects(agent.run(personal, 'web', ignore, undefined, 'paired'), { status: 409 })
  await assert.rejects(
    agent.run({ ...ask, project: 'fillx', runId: 'third' }, 'web', ignore, undefined, 'paired'),
    { status: 409 },
  )
  await agent.run({ ...personal, threadId: 'other' }, 'web', ignore, undefined, 'paired')
  assert.deepEqual(contexts[1]?.tasks, ['Personal notes'])
  assert.equal(contexts[1]?.projectBrief, undefined)
  await assert.rejects(
    agent.run({ ...ask, threadId: 'other', runId: 'fourth' }, 'web', ignore, undefined, 'paired'),
    { status: 409 },
  )
  assert.equal(contexts.length, 2)
})

test(
  'a specialist removed while the first report is in progress never receives the project brief',
  { timeout: 5000 },
  async (t) => {
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const { agent, contexts, owner } = setup(t, async (context) => {
      if (context.bot?.id === 'planner') {
        started.resolve()
        await resume.promise
      }
    })
    const stopped = Promise.withResolvers<void>()
    const detach = agent.store.subscribe((notice) => {
      if (notice.id === 'launch' && notice.type === 'discussion.failed') stopped.resolve()
    })
    t.after(detach)
    const bot = (id: string) => agent.snapshot().bots.find((b) => b.id === id)!
    await owner({
      type: 'discussion.delegate',
      id: 'launch',
      create: { project: 'fanvo', title: 'Launch', body: 'Private context' },
      coordinator: bot('piteser'),
      specialists: [bot('planner'), bot('reviewer')],
    })
    await started.promise
    try {
      await owner({
        type: 'project.update',
        id: 'fanvo',
        brief: '',
        generalists: ['planner'],
        expectedVersion: 'initial',
      })
    } finally {
      resume.resolve()
    }
    await stopped.promise
    assert.deepEqual(
      contexts.map((context) => context.bot?.id),
      ['planner'],
    )
    assert.equal(agent.store.read('discussion', 'launch')?.run?.completed, 1)
  },
)

test('only the paired owner can narrow project membership and replace current context', async (t) => {
  const { agent, contexts, owner } = setup(t)
  const save: Command = {
    type: 'project.update',
    id: 'fanvo',
    expectedVersion: 'initial',
    generalists: ['reviewer'],
    brief: 'Current milestone is launch',
  }
  await assert.rejects(agent.dispatch('update', save, 'telegram'), { status: 403 })
  await assert.rejects(owner({ ...save, generalists: ['cashmine-engineer'] }), { status: 409 })
  await owner(save)
  await assert.rejects(owner(save), { status: 409 })
  await assert.rejects(agent.run(ask, 'web', ignore, undefined, 'paired'), { status: 409 })
  const state = agent.snapshot()
  const projectVersion = state.projects![0]!.version
  assert.deepEqual(
    projectMembers('fanvo', state.bots, state.projects)
      .map((b) => b.id)
      .sort(),
    ['piteser', 'reviewer'],
  )
  await assert.rejects(
    agent.run({ ...ask, projectVersion, botId: 'planner' }, 'web', ignore, undefined, 'paired'),
    { status: 409 },
  )
  await agent.run({ ...ask, projectVersion }, 'web', ignore, undefined, 'paired')
  assert.deepEqual(contexts[0]?.projectBrief, { name: 'Fanvo', brief: save.brief })
  assert.deepEqual(
    contexts[0]?.specialists?.map((b) => b.id),
    ['reviewer'],
  )
  await assert.rejects(
    owner({ type: 'task.create', title: 'Other', project: 'fanvo', botId: 'planner' }),
    { status: 409 },
  )
  await owner({ type: 'task.create', title: 'Ready', project: 'fanvo', botId: 'reviewer' })
  const id = agent.snapshot().tasks[0]!.id
  await assert.rejects(owner({ type: 'task.assign', id, botId: 'planner' }), { status: 409 })
  await assert.rejects(
    owner({
      type: 'discussion.delegate',
      id: 'blocked',
      create: { title: 'Test', body: 'Private', project: 'fanvo' },
      coordinator: state.bots.find((b) => b.coordinator)!,
      specialists: [state.bots.find((b) => b.id === 'planner')!],
    }),
    { status: 409 },
  )
  await owner({ ...save, expectedVersion: projectVersion, brief: '', generalists: [] })
  await assert.rejects(owner({ type: 'task.run', id }), { status: 409 })
  assert.equal(contexts.length, 1)
  assert.equal(teamProject(['fillx-engineer', 'planner']), 'fillx')
  assert.equal(teamProject(['fillx-engineer', 'cashmine-engineer']), undefined)
  assert.doesNotMatch(
    JSON.stringify(agent.store.db.prepare('SELECT * FROM events').all()),
    /milestone|launch/,
  )
})

test('project proposals keep their scope, stay off channel lists and never create personal memories', async (t) => {
  const { agent, owner } = setup(t)
  const request = (runId: string, payload: Record<string, string>) =>
    agent.run(
      { ...ask, runId, prompt: JSON.stringify({ piteser: payload }) },
      'web',
      ignore,
      undefined,
      'paired',
    )
  const noMemory = await request('memory', { kind: 'memory', text: 'Private plan' })
  assert.equal(noMemory.approvalId, undefined)
  assert.equal(agent.snapshot().memories.length, 0)
  const turn = await request('task', { kind: 'task', title: 'Private plan' })
  const handler = createChannelHandler(agent)
  const message = (text: string) =>
    handler(
      { source: 'telegram', account: ['owner'], conversation: ['chat'], text, deliveryId: text },
      new AbortController().signal,
    )
  assert.doesNotMatch(String(await message('approvals')), /Private plan/)
  const decision = { type: 'approval.decide', id: turn.approvalId!, approve: true } as const
  await assert.rejects(agent.dispatch('approve', decision, 'slack'), { status: 403 })
  await owner(decision)
  const task = agent.snapshot().tasks[0]!
  assert.equal(task.project, 'fanvo')
  await owner({
    type: 'discussion.create',
    id: 'post',
    project: 'fanvo',
    title: 'Launch',
    body: 'Context',
  })
  for (const cmd of [
    { type: 'thread.delete', id: ask.threadId },
    { type: 'thread.rename', id: ask.threadId, title: 'Renamed' },
    { type: 'discussion.comment', id: 'post', body: 'Postscript' },
    { type: 'discussion.delete', id: 'post' },
  ] satisfies Command[]) {
    await assert.rejects(agent.dispatch(cmd.type, cmd, 'telegram'), { status: 403 })
    await assert.rejects(agent.dispatch(cmd.type, cmd, 'web'), { status: 403 })
  }
  assert.doesNotMatch(String(await message('tasks')), /Private plan/)
  await assert.rejects(
    agent.dispatch('set', { type: 'task.set', id: task.id, done: true }, 'slack'),
    { status: 403 },
  )
})
