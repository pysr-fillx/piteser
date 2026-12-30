import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseEvent } from '../apps/bot/src/automation/events.ts'
import { AutomationQueue } from '../apps/bot/src/automation/queue.ts'

const scope = {
  repository: 'Acme/api',
  accountId: '123456789012',
  region: 'us-east-1',
  alarmName: 'staging-errors',
}
const workflow = {
  action: 'completed',
  repository: { full_name: 'acme/api' },
  workflow_run: {
    id: 42,
    run_attempt: 1,
    status: 'completed',
    conclusion: 'failure',
    name: 'untrusted title',
  },
}
const alarm = {
  source: 'aws.cloudwatch',
  'detail-type': 'CloudWatch Alarm State Change',
  id: 'ABCD1111-2222-4333-8444-555555555555',
  account: scope.accountId,
  region: scope.region,
  detail: { alarmName: scope.alarmName, state: { value: 'ALARM', reason: 'untrusted reason' } },
  resources: ['arn:aws:cloudwatch:us-east-1:123456789012:alarm:staging-errors'],
}
const github = parseEvent(workflow, scope)!
const aws = parseEvent(alarm, scope)!
const first = { source: 'github', serviceId: 'monitor', agentId: 'investigator' } as const
const rules = [first, { ...first, source: 'aws' }] as const

test('ingest only the configured failures and project deliveries onto identifiers', () => {
  assert.deepEqual(github, { source: 'github', identity: 'acme/api', eventId: '42:1' })
  assert.deepEqual(aws, {
    source: 'aws',
    identity: '123456789012:us-east-1:staging-errors',
    eventId: alarm.id.toLowerCase(),
  })
  const run = workflow.workflow_run
  const detail = alarm.detail
  for (const input of [
    null,
    {},
    { ...workflow, ...alarm },
    { ...workflow, action: 'requested' },
    { ...workflow, repository: { full_name: 'another/api' } },
    { ...workflow, workflow_run: { ...run, repository: { full_name: 'another/api' } } },
    { ...workflow, workflow_run: { ...run, conclusion: 'success' } },
    { ...workflow, workflow_run: { ...run, id: 'injected' } },
    { ...workflow, workflow_run: { ...run, run_attempt: -1 } },
    { ...alarm, account: '111111111111' },
    { ...alarm, region: 'us-west-1' },
    { ...alarm, detail: { ...detail, alarmName: 'production-errors' } },
    { ...alarm, detail: { ...detail, state: { value: 'OK' } } },
    { ...alarm, id: 'injected' },
    { ...alarm, resources: ['other'] },
  ])
    assert.equal(parseEvent(input, scope), null)
  assert.equal(parseEvent(workflow, {}), null)
  assert.equal(parseEvent(alarm, {}), null)
})

test('an inactive receipt stays passive and claims use the current scope and service grants', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-rules-'))
  t.after(() => rm(directory, { force: true, recursive: true }))
  const initial = new AutomationQueue(directory)
  try {
    assert.equal(initial.record(github), 'stored')
    assert.equal(initial.record(aws, rules), 'stored')
  } finally {
    initial.close()
  }
  assert.equal((await stat(join(directory, 'automation.sqlite'))).mode & 0o777, 0o600)
  const queue = new AutomationQueue(directory)
  t.after(() => queue.close())
  assert.equal(queue.record(github, rules), 'duplicate')
  assert.equal(queue.record(aws, rules), 'duplicate')
  assert.deepEqual(
    queue.recent().map((row) => row.status),
    ['queued', 'received'],
  )
  assert.throws(() => queue.record(github, [first, first]), /rule/)
  assert.throws(() => queue.record(github, [{ ...first, serviceId: 'owner' }]), /rule/)
  assert.equal(await queue.process(scope, [], async () => 'unexpected'), 0)
  assert.equal(
    await queue.process({ ...scope, region: 'us-west-1' }, rules, async () => 'unexpected'),
    0,
  )
  const rerun = parseEvent(
    { ...workflow, workflow_run: { ...workflow.workflow_run, run_attempt: 2 } },
    scope,
  )!
  assert.equal(queue.record(rerun, rules), 'stored')
  assert.equal(
    await queue.process(
      scope,
      rules,
      async ({ context, prompt }) => {
        assert.equal(context.audience, 'private')
        assert.equal(context.actorId, first.serviceId)
        assert.equal(context.agentId, first.agentId)
        assert.match(prompt, /run 42, attempt 2/)
        assert.doesNotMatch(prompt, /untrusted|acme/i)
        return 'private result'
      },
      rerun,
    ),
    1,
  )
  const [completed, pending] = queue.recent()
  assert.equal(completed?.report, 'private result')
  assert.equal(pending?.status, 'queued')
  assert.equal(
    await queue.process(scope, rules, async ({ prompt }) => {
      assert.match(prompt, /CloudWatch/)
      assert.doesNotMatch(prompt, /untrusted|staging-errors/)
      return 'secret=sensitive'
    }),
    1,
  )
  assert.equal(queue.recent()[1]?.report, '[redacted]')
  assert.equal(queue.recent()[2]?.runId, null)
  assert.equal(await queue.process(scope, rules, async () => 'unexpected'), 0)
})

test('a second worker cannot claim a running item or replay an interrupted investigation', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-claim-'))
  t.after(() => rm(directory, { force: true, recursive: true }))
  const worker = new AutomationQueue(directory)
  const other = new AutomationQueue(directory)
  t.after(() => other.close())
  worker.record(github, rules)
  const blocked = Promise.withResolvers<string>()
  const active = worker.process(scope, rules, async () => blocked.promise)
  assert.equal(other.recent()[0]?.status, 'running')
  assert.equal(await other.process(scope, rules, async () => 'unexpected'), 0)
  worker.close()
  blocked.resolve('lost result')
  await assert.rejects(active)
  assert.equal(other.record(github, rules), 'duplicate')
  assert.equal(await other.process(scope, rules, async () => 'unexpected'), 0)
  assert.equal(other.recent()[0]?.status, 'running')
})

test('draining is bounded and provider exceptions leave only a failed outcome', async (t) => {
  const queue = new AutomationQueue(':memory:')
  t.after(() => queue.close())
  for (let index = 1; index <= 21; index++)
    queue.record({ ...github, eventId: index + ':1' }, rules)
  assert.equal(
    await queue.process(scope, rules, async () => {
      throw new Error('sensitive')
    }),
    20,
  )
  assert.equal(queue.recent().filter((row) => row.status === 'failed').length, 20)
  assert.equal(queue.recent()[0]?.status, 'queued')
  assert.equal(await queue.process(scope, rules, async () => '  '), 1)
  assert.equal(new Set(queue.recent().map((row) => row.runId)).size, 21)
  assert.ok(queue.recent().every((record) => record.report === null))
  assert.doesNotMatch(JSON.stringify(queue.recent()), /sensitive/)
  assert.throws(() => queue.recent(0))
})
