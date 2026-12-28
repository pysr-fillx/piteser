import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { Agent, Store, type Notice } from '@piteser/agent'
import { command, type ChatContext, type Command } from '@piteser/core'

const id = 'brief'
const session = 'paired'
const create = { title: 'CashMine analytics', body: 'Identify the weekly sender. Check AWS.' }
const limits = { timeout: 5000 }

function fixture(t: TestContext) {
  const store = new Store(':memory:')
  const reads: { id: string; query: string; aws: boolean | undefined }[] = []
  const calls: ChatContext[] = []
  const events: Notice['type'][] = []
  const agent = new Agent(
    store,
    {
      providers: () => [
        { id: 'cod', label: 'Test', available: true, models: ['local'], defaultModel: 'local' },
      ],
      async *generate(input) {
        calls.push(input)
        yield 'report from ' + (input.bot?.id ?? 'guest')
      },
    },
    {
      connections: [],
      lookup: async () => assert.fail('Unexpected connector'),
      specialists: {
        scopes: {},
        async read(id, query, _signal, aws) {
          reads.push({ id, query, aws })
          return 'evidence for ' + id
        },
      },
    },
  )
  t.after(() => agent.close())
  store.subscribe((notice) => events.push(notice.type))
  const finished = (type: Notice['type'] = 'discussion.completed') => {
    const done = Promise.withResolvers<void>()
    const detach = store.subscribe((notice) => {
      if (notice.type !== type || notice.id !== id) return
      detach()
      done.resolve()
    })
    return done.promise
  }
  const send = (cmd: Command, key: string = randomUUID()) =>
    agent.dispatch(key, cmd, 'web', session)
  const post = () => store.read('discussion', id)!
  const engineer = store.read('bot', 'cashmine-engineer')!
  const maintainer = store.read('bot', 'cashmine-maintainer')!
  const fillx = store.read('bot', 'fillx-engineer')!
  const coordinator = store.read('bot', 'piteser')!
  const delegate = {
    type: 'discussion.delegate' as const,
    id,
    specialists: [engineer, maintainer],
    coordinator,
  }
  return {
    agent,
    store,
    send,
    delegate,
    engineer,
    maintainer,
    fillx,
    post,
    finished,
    calls,
    reads,
    events,
  }
}

test(
  'a reviewed brief commits once and Piteser synthesizes the specialist reports',
  limits,
  async (t) => {
    const { store, send, delegate, engineer, maintainer, post, finished, calls, reads, events } =
      fixture(t)
    let startedAtCreation = false
    store.subscribe(({ type }) => {
      if (type === 'discussion.created') startedAtCreation = post().running
    })
    const done = finished()
    await send({ ...delegate, create }, 'send-once')
    await done
    assert.ok(startedAtCreation)
    assert.deepEqual(events, [
      'discussion.created',
      'discussion.started',
      ...Array.from({ length: 3 }, () => [
        'discussion.turn_claimed',
        'discussion.reply_posted',
      ]).flat(),
      'discussion.completed',
    ])
    await assert.rejects(send(delegate, 'send-once'), { status: 409 })
    await assert.rejects(send({ ...delegate, create }), { status: 409 })
    assert.deepEqual(
      calls.map((c) => c.bot?.id),
      [engineer.id, maintainer.id, 'piteser'],
    )
    assert.deepEqual(
      calls.map((c) => c.boardRole),
      ['specialist', 'specialist', 'coordinator'],
    )
    assert.deepEqual(
      calls.map((c) => c.discussion?.name),
      ['CashMine Engineer', 'CashMine Maintainer', 'Piteser'],
    )
    assert.deepEqual(
      reads,
      [engineer, maintainer].map((bot) => ({
        id: bot.id,
        query: create.title + '\n' + create.body,
        aws: true,
      })),
    )
    assert.equal(calls[0]!.projectContext, 'evidence for ' + engineer.id)
    assert.equal(calls[2]!.projectContext, undefined)
    const { comments, run } = post()
    assert.deepEqual(run?.delegation, {
      specialists: delegate.specialists,
      coordinator: delegate.coordinator,
    })
    assert.equal(run?.status, 'completed')
    for (const [index, comment] of comments.entries()) {
      assert.equal(comment.takeaway, comment.body)
      assert.equal(comment.boardRole, calls[index]!.boardRole)
      assert.equal(comment.parentId, comments[index - 1]?.id)
      assert.equal(JSON.parse(calls[index]!.prompt).comments.length, index)
    }
    assert.equal(comments.length, 3)
    assert.doesNotMatch(
      JSON.stringify(store.db.prepare('SELECT * FROM events').all()),
      /weekly sender|report from|evidence for/,
    )
  },
)

test('delegation requires paired owner approval of an unchanged, distinct team before creating a post', async (t) => {
  const { agent, store, send, delegate, engineer, maintainer, fillx, reads, calls, events } =
    fixture(t)
  const request = { ...delegate, create }
  for (const invalid of [
    { specialists: [] },
    { specialists: [engineer, engineer] },
    { specialists: [engineer, maintainer, fillx, store.read('bot', 'planner')] },
    { create: { ...create, body: '  ' } },
    { parentId: 'x' },
    { rounds: 2 },
    { participants: [engineer] },
    { attachmentIds: [randomUUID()] },
  ])
    assert.equal(command.safeParse({ ...request, ...invalid }).success, false)
  await assert.rejects(agent.dispatch('unpaired', request, 'web'), { status: 403 })
  for (const source of ['slack', 'telegram'] as const)
    await assert.rejects(agent.dispatch(source, request, source, session), { status: 403 })
  await assert.rejects(send(delegate), { status: 404 })
  for (const changed of [
    { coordinator: engineer },
    { specialists: [delegate.coordinator] },
    { coordinator: { ...delegate.coordinator, role: 'New leader' } },
    { specialists: [{ ...engineer, role: 'Forged' }] },
    { specialists: [{ ...engineer, id: 'other' }] },
    { specialists: [{ ...engineer, model: 'changed' }] },
  ])
    await assert.rejects(send({ ...request, ...changed }), { status: 409 })
  assert.deepEqual(events, [])
  store.commit(null, { type: 'bot.updated', bot: { ...engineer, model: 'unavailable' } })
  await assert.rejects(send(request), { status: 409 })
  await assert.rejects(send({ ...request, specialists: [store.read('bot', engineer.id)!] }), {
    status: 422,
  })
  assert.equal(store.read('discussion', id), undefined)
  assert.equal(calls.length + reads.length, 0)
})

test(
  'cross-project delegation isolates reports and disables AWS while Piteser receives all replies',
  limits,
  async (t) => {
    const { send, delegate, engineer, maintainer, fillx, post, finished, calls, reads } = fixture(t)
    const done = finished()
    await send({ ...delegate, create, specialists: [engineer, fillx, maintainer] })
    await done
    assert.deepEqual(
      reads.map((r) => r.aws),
      [false, false, false],
    )
    const { comments } = post()
    assert.equal(JSON.parse(calls[1]!.prompt).replyTo, 'post')
    assert.equal(comments[1]!.parentId, undefined)
    assert.equal(comments[2]!.parentId, comments[0]!.id)
    assert.doesNotMatch(calls[1]!.prompt, /report from cashmine/)
    assert.doesNotMatch(calls[2]!.prompt, /report from fillx/)
    assert.match(calls[2]!.prompt, /report from cashmine-engineer/)
    assert.equal(JSON.parse(calls[3]!.prompt).comments.length, 3)
  },
)

test(
  'private reports stay out of freeform rounds and the next delegation shares only the brief',
  limits,
  async (t) => {
    const { agent, send, delegate, engineer, post, finished, calls, reads } = fixture(t)
    const attached = agent.files.upload(
      { name: 'private.txt', type: 'text/plain', bytes: Buffer.from('private attachment') },
      'web',
      session,
    )
    await send({ type: 'discussion.create', id, ...create, attachmentIds: [attached.id] })
    await send({ type: 'discussion.comment', id, body: 'Private aside' })
    const ownerComment = post().comments[0]!
    const first = finished()
    await send(delegate)
    await first
    const report = post().comments[1]!
    const invite = { type: 'discussion.start' as const, id, participants: [engineer] }
    await assert.rejects(send({ ...invite, parentId: report.id }), { status: 409 })
    const guest = finished()
    await send({ ...invite, parentId: ownerComment.id })
    await guest
    const freeform = calls.at(-1)!
    assert.match(freeform.prompt, /Private aside/)
    assert.doesNotMatch(freeform.prompt, /report from/)
    assert.equal(freeform.bot, undefined)
    assert.equal(freeform.boardRole, undefined)
    assert.equal(reads.length, 2)
    const second = finished()
    await send(delegate)
    await second
    assert.equal(JSON.parse(calls[4]!.prompt).comments.length, 0)
    for (const input of calls) {
      assert.equal(input.attachments, undefined)
      if (input.boardRole)
        assert.doesNotMatch(input.prompt, /Private aside|private.txt|report from guest/)
    }
  },
)

test(
  'a stop or removed recipient between reports prevents further delegation',
  limits,
  async (t) => {
    const { send, store, delegate, maintainer, finished, post, reads, calls } = fixture(t)
    for (const action of ['stop', 'delete']) {
      const done = finished(action === 'stop' ? 'discussion.cancelled' : 'discussion.failed')
      const detach = store.subscribe((notice) => {
        if (notice.type !== 'discussion.reply_posted') return
        if (action === 'stop') void send({ type: 'discussion.stop', id })
        else store.commit(null, { type: 'bot.deleted', id: maintainer.id })
      })
      await send(action === 'stop' ? { ...delegate, create } : delegate)
      await done
      detach()
      assert.equal(post().run?.completed, 1)
    }
    assert.equal(reads.length, 2)
    assert.equal(calls.length, 2)
  },
)
