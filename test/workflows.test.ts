import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Agent, readSlackTargets, Store } from '@piteser/agent'
import {
  command,
  readyForReview,
  workflowBrief,
  workflowDiscussionId,
  type ChatContext,
  type Command,
  type Question,
  type SlackVerificationTarget,
} from '@piteser/core'

const definition = {
  title: 'Weekly analytics',
  brief: 'Check AWS. Weekly analytics in #analytics on 2026-12-28.',
  inputs: ['Deployment', 'Question'],
  finish: 'List unknowns first.',
  specialistIds: ['cashmine-maintainer', 'cashmine-engineer'],
  project: 'cashmine' as const,
}
const rule = {
  title: 'Weekly analytics',
  project: 'cashmine',
  botId: 'BAPP',
  channelId: 'C123',
  channel: 'analytics',
  period: 'previous_week',
  offsetMinutes: 420,
}
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'piteser-jobs-'))
  const file = join(dir, 'slack-verification.json')
  writeFileSync(file, JSON.stringify([rule]), { mode: 0o600 })
  const calls: ChatContext[] = []
  const checks: SlackVerificationTarget[] = []
  const aws: (boolean | undefined)[] = []
  const open = () =>
    new Agent(
      new Store(dir),
      {
        providers: () => [
          { id: 'cod', label: 'local', available: true, models: ['test'], defaultModel: 'test' },
        ],
        async *generate(input) {
          calls.push(input)
          if (input.discussion) yield 'A report'
          else
            yield JSON.stringify({
              piteser: {
                kind: 'clarify',
                title: 'Investigate',
                question: 'Which release?',
                body: 'Gather supporting evidence.',
                finish: 'Give the result.',
                specialistIds: ['planner'],
              },
            })
        },
      },
      {
        lookup: async () => assert.fail('Unexpected lookup'),
        connections: [],
        slackVerification: {
          select: readSlackTargets(file)!,
          verify: async (target) => {
            checks.push(target)
            return { ...target, status: 'not_found' }
          },
        },
        specialists: {
          scopes: { 'cashmine-engineer': { repos: ['example/service'], aws: true } },
          async read(_bot, _query, _signal, allow) {
            aws.push(allow)
            return 'local evidence'
          },
        },
      },
    )
  let service = open()
  t.after(async () => {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const next = () => service.snapshot().questions![0]!
  const job = () => service.snapshot().workflows!.find((job) => job.kind === 'research')!
  const review = (item = next()) => ({
    type: 'workflow.start' as const,
    id: item.id,
    expected: item.version,
    reviewedBrief: workflowBrief(item),
    specialists: item.workflow.specialistIds.map((id) => service.store.read('bot', id)!),
    coordinator: service.store.read('bot', 'piteser')!,
    repositories: item.workflow.specialistIds.map(
      (id) => service.snapshot().specialistScopes?.[id]?.repos ?? [],
    ),
  })
  return {
    calls,
    checks,
    aws,
    job,
    next,
    review,
    file,
    service: () => service,
    restart: async () => {
      await service.close()
      service = open()
    },
    send: (cmd: Command, session = 'phone') => service.dispatch(randomUUID(), cmd, 'web', session),
    completed: (item: Question) =>
      new Promise<void>((resolve) => {
        const off = service.store.subscribe((notice) => {
          if (
            notice.type === 'discussion.completed' &&
            notice.id === workflowDiscussionId(item.id)
          ) {
            off()
            resolve()
          }
        })
      }),
  }
}

test(
  'a workflow draft survives restart, asks only once and requires a fresh reviewed team on any paired device',
  { timeout: 5000 },
  async (t) => {
    const { service, send, job, next, review, calls, checks, aws, restart, completed } = setup(t)
    const create = { type: 'workflow.create' as const, definition }
    for (const source of ['slack', 'telegram', 'web'] as const)
      await assert.rejects(service().dispatch(randomUUID(), create, source), { status: 403 })
    assert.equal(
      command.safeParse({ ...create, definition: { ...definition, workspace: {} } }).success,
      false,
    )
    await send(create)
    const prepare = {
      type: 'workflow.prepare' as const,
      id: job().id,
      expected: job().version,
      answers: ['Production', ''],
    }
    await send(prepare)
    const pending = next()
    assert.ok(!readyForReview(pending))
    await assert.rejects(send(prepare), { status: 409 })
    await assert.rejects(send(review()), { status: 422 })
    await restart()
    assert.deepEqual(next(), pending)
    const answer = {
      type: 'question.answer' as const,
      id: pending.id,
      expected: pending.version,
      answers: ['Production', 'What shipped?'],
    }
    await send(answer, 'laptop')
    await assert.rejects(send(answer), { status: 409 })
    const item = next()
    assert.ok(readyForReview(item))
    assert.equal(calls.length, 0)
    const cmd = review()
    assert.equal(command.safeParse({ ...cmd, workspace: {} }).success, false)
    await assert.rejects(send({ ...cmd, specialists: cmd.specialists.toReversed() }), {
      status: 409,
    })
    await assert.rejects(send({ ...cmd, repositories: [] }), { status: 409 })
    await assert.rejects(
      send({ ...cmd, reviewedBrief: { title: cmd.reviewedBrief.title, body: 'Changed' } }),
      { status: 409 },
    )
    await send({ ...cmd.specialists[0]!, type: 'bot.update', role: 'Different instructions' })
    await assert.rejects(send(cmd), { status: 409 })
    assert.equal(calls.length, 0)
    const running = completed(item)
    await send(review())
    await assert.rejects(send(review(item)), { status: 409 })
    await running
    assert.equal(next(), undefined)
    assert.equal(checks.length, 0)
    assert.deepEqual(aws, [false, false])
    assert.deepEqual(
      calls.map((c) => c.bot?.id),
      [...definition.specialistIds, 'piteser'],
    )
    assert.match(calls[0]!.prompt, /What shipped/)
    assert.match(calls[0]!.prompt, /List unknowns/)
    assert.equal(service().snapshot().discussions[0]?.project, 'cashmine')
    assert.equal(service().snapshot().discussions[0]?.workflowId, job().id)
  },
)

test('edits withdraw old questions, invalid teams are blocked, withdrawals and expiry prevent stale replay', async (t) => {
  const { send, job, next, review, restart, service } = setup(t)
  await assert.rejects(
    send({ type: 'workflow.create', definition: { ...definition, project: 'nep2' } }),
    { status: 409 },
  )
  await send({ type: 'workflow.create', definition })
  const first = job()
  const prepare = () =>
    send({ type: 'workflow.prepare', id: job().id, expected: job().version, answers: ['', ''] })
  await prepare()
  const stale = review()
  await send({
    type: 'workflow.edit',
    id: first.id,
    expected: first.version,
    definition: { ...definition, title: 'Updated' },
  })
  assert.equal(next(), undefined)
  assert.equal(first.id, job().id)
  assert.notEqual(first.version, job().version)
  await assert.rejects(send(stale), { status: 409 })
  await prepare()
  await send({ type: 'question.withdraw', id: next().id, expected: next().version })
  assert.equal(next(), undefined)
  await prepare()
  const item = next()
  service().store.commit(null, {
    type: 'question.answered',
    question: { ...item, expiresAt: Date.now() - 1 },
  })
  await assert.rejects(send(review(item)), { status: 409 })
  await restart()
  assert.equal(service().store.list('question').length, 0)
  await prepare()
  await send({ type: 'workflow.delete', id: job().id, expected: job().version })
  assert.equal(next(), undefined)
  assert.equal(job(), undefined)
})

test(
  'weekly delivery checks require the configured host rule and the exact reviewed date, channel and report',
  { timeout: 5000 },
  async (t) => {
    const { send, next, review, service, file, checks, completed } = setup(t)
    const job = service().snapshot().workflows![0]!
    assert.equal(job.kind, 'delivery')
    assert.doesNotMatch(JSON.stringify(job), /BAPP|C123/)
    const prepare = (answers: string[]) =>
      send({ type: 'workflow.prepare', id: job.id, expected: job.version, answers })
    await assert.rejects(prepare(['Weekly analytics', '#unapproved', '2026-12-28']), {
      status: 422,
    })
    await assert.rejects(prepare(['Unknown', '#analytics', '2026-12-28']), { status: 422 })
    await assert.rejects(prepare(['Weekly analytics', '#analytics', '2026-02-30']), { status: 422 })
    await prepare(['Weekly analytics', '#analytics', '2026-12-28'])
    const item = next()
    writeFileSync(file, JSON.stringify([{ ...rule, botId: 'BNEW' }]))
    await assert.rejects(send(review()), { status: 409 })
    assert.equal(checks.length, 0)
    writeFileSync(file, JSON.stringify([rule]))
    const done = completed(item)
    await send(review())
    await done
    const { project: _project, ...expected } = rule
    assert.deepEqual(checks, [{ ...expected, date: '2026-12-28' }])
    const post = service().store.read('discussion', workflowDiscussionId(item.id))!
    assert.equal(post.comments.at(-1)?.slackVerification?.status, 'not_found')
  },
)

test('coordinator clarifications stay private, deduplicate, and disappear with their source chat', async (t) => {
  const { service, next, send, checks } = setup(t)
  const ask = (source: 'web' | 'slack', threadId: string) =>
    service().run(
      {
        threadId,
        runId: randomUUID(),
        prompt: 'Help review the release.',
        provider: 'cod',
        model: 'test',
      },
      source,
      () => {},
      undefined,
      'paired',
    )
  const outside = await ask('slack', 'slack-1')
  assert.equal(outside.questionId, undefined)
  assert.equal(next(), undefined)
  const first = await ask('web', 'private')
  assert.equal(first.questionId, next().id)
  const second = await ask('web', 'private')
  assert.notEqual(first.questionId, second.questionId)
  assert.equal(service().snapshot().questions?.length, 1)
  await send({
    type: 'question.answer',
    id: next().id,
    expected: next().version,
    answers: ['release 12'],
  })
  assert.equal(service().snapshot().discussions.length, 0)
  await send({ type: 'thread.delete', id: 'private' })
  assert.equal(next(), undefined)
  assert.equal(checks.length, 0)
})
