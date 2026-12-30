import assert from 'node:assert/strict'
import { workflowBrief, workflowDiscussionId, type Command } from '@piteser/core'
import {
  activityResult,
  type ActivityEntry,
  type ActivityQuery,
} from '@piteser/core/operations/activity'
import { intakeResult, type IntakeRef } from '@piteser/core/operations/intake'
import { workResult, type WorkRef } from '@piteser/core/operations/work'
import { createChannelHandler, stableId } from '../../apps/bot/src/channels/handler.ts'
import { scenario } from '../harness.ts'

export default scenario('handoffs', async (sim) => {
  const brief = {
    title: 'Review the totals',
    body: 'Check the daily totals.',
    specialistIds: ['reviewer'],
  }
  const app = await sim.boot({
    channels: { slack: true, telegram: true },
    models: {
      providers: () => [
        { id: 'cod', label: 'Local', available: true, models: ['test'], defaultModel: 'test' },
      ],
      async *generate(input) {
        if (input.prompt === 'Propose a task')
          yield '{"piteser":{"kind":"task","title":"Review the daily totals"}}'
        else if (input.runId === 'prepare-board')
          yield JSON.stringify({ piteser: { kind: 'board', ...brief } })
        else if (input.runId === 'prepare-workflow')
          yield JSON.stringify({
            piteser: {
              kind: 'clarify',
              ...brief,
              question: 'Which day?',
              finish: 'Summarize privately.',
            },
          })
        else yield 'Private response'
      },
    },
  })
  let sequence = 0
  const dispatch = (command: Command) =>
    app.send('/api/commands', { requestId: 'handoff-' + ++sequence, command })
  async function inspect(focus: IntakeRef) {
    const result = await app.read('intake', intakeResult, { focus })
    assert.equal(result.view, 'source')
    return result.detail
  }
  async function item(lookup: WorkRef) {
    const result = await app.read('work', workResult, { lookup, timeline: true })
    assert.equal(result.matching, 1)
    return result.items[0]!
  }
  async function history(input: ActivityQuery = {}) {
    const entries: ActivityEntry[] = []
    let page = await app.read('activity', activityResult, input)
    for (;;) {
      entries.push(...page.entries)
      if (!page.next) break
      page = await app.read('activity', activityResult, { ...input, before: page.next })
    }
    assert.equal(new Set(entries.map((event) => event.revision)).size, entries.length)
    return entries
  }
  for (const source of ['telegram', 'slack'] as const) {
    const account = ['workspace', 'owner'] as const
    const conversation = ['private', 'main'] as const
    const chat = { kind: 'thread', id: stableId(source, account, conversation) } as const
    async function dm(deliveryId: string, prompt: string, outcome: 'sent' | 'unknown' = 'sent') {
      const reply = await createChannelHandler(app.agent)(
        { source, account, conversation, deliveryId, text: 'ask ' + prompt },
        undefined,
        (observe) => {
          assert.equal(observe('sending'), true)
          assert.equal(observe(outcome), true)
        },
      )
      assert.ok(reply)
      return { ...chat, entry: stableId(source, account, deliveryId) }
    }
    const first = await dm('first', 'What is the report status?', 'unknown')
    async function original() {
      const intake = await inspect(first)
      assert.equal(intake?.item.status, 'unknown')
      assert.deepEqual(intake.work, chat)
      const events = (await history({ source })).filter(
        (entry) => entry.intake?.entry === first.entry,
      )
      assert.deepEqual(
        events.map((event) => event.type),
        ['delivery.unknown', 'delivery.sending', 'run.started'],
      )
      for (const event of events) {
        assert.deepEqual(event.intake, first)
        assert.deepEqual(event.work, chat)
      }
      return events
    }
    const before = await original()
    const proposal = await dm('second', 'Propose a task')
    assert.deepEqual((await inspect(proposal))?.work, chat)
    assert.deepEqual(await original(), before)
    const approval = app.agent.snapshot().approvals.find((action) => action.threadId === chat.id)!
    await dispatch({ type: 'approval.decide', id: approval.id, approve: true })
    assert.deepEqual(await original(), before)
    const task = (await inspect(proposal))?.work
    assert.equal(task?.kind, 'task')
    const handed = await item(task)
    assert.equal(handed.source, source)
    assert.deepEqual(handed.intake, proposal)
    assert.equal((await item(chat)).delivery?.unknown, 1)
    const trace = await history({ work: task })
    assert.ok(trace.some((event) => event.type === 'action.completed'))
    assert.ok(trace.some((event) => event.type === 'delivery.sent'))
    for (const event of trace) assert.deepEqual(event.intake, proposal)
    await app.restart()
    assert.deepEqual(await original(), before)
    assert.deepEqual(await history({ work: task }), trace)
    // Move the original receipt beyond the first Activity page.
    for (let i = 0; i < 11; i++) await dm('later-' + i, 'Another message')
    assert.deepEqual(await original(), before)
    assert.deepEqual(await history({ work: task }), trace)
    assert.deepEqual((await inspect(proposal))?.work, task)
    await dispatch({ type: 'thread.delete', id: chat.id })
    await app.restart()
    assert.equal(await inspect(first), null)
    assert.equal(await inspect(proposal), null)
    assert.equal((await item(task)).intake, undefined)
    assert.equal((await item(task)).source, 'task')
    assert.deepEqual(await history({ source }), [])
    const newMessage = await dm('new-lifetime', 'Start again')
    assert.deepEqual((await inspect(newMessage))?.work, chat)
    assert.equal(await inspect(first), null)
    assert.equal((await history({ work: chat })).length, 3)
    sim.step('The original unconfirmed DM survives approval and pagination until deletion', {
      source,
    })
  }

  const chat = { kind: 'thread', id: 'web-discussion' } as const
  const ask = (runId: string) =>
    app.agent.run(
      { threadId: chat.id, runId, provider: 'cod', model: 'test', prompt: 'Review the totals.' },
      'web',
      () => {},
      undefined,
      'paired',
    )
  const team = {
    coordinator: app.store.read('bot', 'piteser')!,
    specialists: [app.store.read('bot', 'reviewer')!],
  }
  const boardTurn = await ask('prepare-board')
  const draft = boardTurn.boardDraft!
  const board = { kind: 'discussion', id: draft.id } as const
  const fromBoard = { ...chat, entry: boardTurn.id }
  await ask('before-board')
  await dispatch({
    type: 'discussion.delegate',
    id: board.id,
    ...team,
    create: { title: draft.title, body: draft.body },
  })
  await sim.advance(0)
  assert.equal((await item(board)).status, 'completed')
  assert.deepEqual((await item(board)).intake, fromBoard)
  const workflowTurn = await ask('prepare-workflow')
  const fromWorkflow = { ...chat, entry: workflowTurn.id }
  const question = app.agent.snapshot().questions!.find((q) => q.id === workflowTurn.questionId)!
  const questionRef = { kind: 'question', id: question.id } as const
  assert.deepEqual((await item(questionRef)).intake, fromWorkflow)
  await ask('before-workflow')
  await dispatch({
    type: 'question.answer',
    id: question.id,
    expected: question.version,
    answers: ['Today'],
  })
  const answered = app.agent.snapshot().questions!.find((q) => q.id === question.id)!
  await dispatch({
    type: 'workflow.start',
    id: answered.id,
    expected: answered.version,
    ...team,
    repositories: [[]],
    reviewedBrief: workflowBrief(answered),
  })
  await sim.advance(0)
  const workflow = { kind: 'discussion', id: workflowDiscussionId(question.id) } as const
  assert.equal((await item(questionRef)).id, workflow.id)
  async function verifyWeb() {
    for (const [work, origin] of [
      [board, fromBoard],
      [workflow, fromWorkflow],
    ] as const) {
      const current = await item(work)
      assert.deepEqual(current.intake, origin)
      assert.equal(current.source, 'web')
      assert.deepEqual((await inspect(origin))?.work, work)
      const events = await history({ work })
      assert.equal(events.filter((event) => event.type === 'run.started').length, 1)
      assert.ok(events.some((event) => event.type === 'discussion.completed'))
      for (const event of events) {
        assert.deepEqual(event.work, work)
        assert.deepEqual(event.intake, origin)
        assert.equal(event.source, 'web')
      }
    }
    const questions = (await history({ work: questionRef })).filter((event) =>
      event.type.startsWith('question.'),
    )
    assert.deepEqual(
      questions.map((event) => event.type),
      ['question.started', 'question.answered', 'question.requested'],
    )
  }
  await verifyWeb()
  await ask('after-both')
  await app.restart()
  await verifyWeb()
  assert.deepEqual(
    (await history({ work: chat })).map((entry) => entry.intake?.entry),
    ['after-both', 'before-workflow', 'before-board'],
  )
  sim.step(
    'Later web turns leave both the reviewed Board draft and the workflow on their original source',
  )
  await dispatch({ type: 'discussion.delete', id: board.id })
  await dispatch({
    type: 'discussion.create',
    id: board.id,
    title: 'Separate post',
    body: 'A new goal.',
  })
  await app.restart()
  assert.equal((await item(board)).intake, undefined)
  assert.equal((await item(board)).source, 'board')
  assert.deepEqual(
    (await history({ work: board })).map((entry) => entry.type),
    ['discussion.created'],
  )
  assert.deepEqual((await inspect(fromBoard))?.work, chat)
  assert.deepEqual((await inspect(fromWorkflow))?.work, workflow)
  await dispatch({ type: 'thread.delete', id: chat.id })
  await app.restart()
  assert.equal(await inspect(fromWorkflow), null)
  assert.equal((await item(workflow)).intake, undefined)
  assert.deepEqual(await history({ work: chat }), [])
  sim.step(
    'Deleting the Board target or original thread severs its links across ID reuse and restart',
  )
})
