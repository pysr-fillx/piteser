import assert from 'node:assert/strict'
import { test } from 'node:test'
import { awsTools } from '../apps/bot/src/tools/aws.ts'

const target = {
  profile: 'staging',
  accountId: '123456789012',
  region: 'us-east-1',
  cluster: 'staging',
  service: 'api',
  logGroup: '/ecs/staging',
}
const identity = { Account: target.accountId }
const signal = new AbortController().signal
const state = {
  serviceName: 'api',
  status: 'ACTIVE',
  runningCount: 1,
  desiredCount: 2,
  events: [{ message: 'unhealthy' }],
}
const log = { timestamp: 123, message: 'missing config' }

test('AWS validates the account on each read and uses fixed ARNs, windows and output allowlists', async () => {
  const calls: string[][] = []
  const tools = awsTools(target, async (program, args, passed) => {
    assert.equal(passed, signal)
    assert.equal(program, 'aws')
    assert.deepEqual(args.slice(-7), [
      '--profile',
      'staging',
      '--region',
      'us-east-1',
      '--output',
      'json',
      '--no-cli-pager',
    ])
    calls.push(args.slice(0, -7))
    if (args[0] === 'sts') return identity
    if (args[0] === 'ecs')
      return { services: [{ ...state, deployments: ['internal'] }], failures: [] }
    return {
      events: [
        { ...log, logStreamName: 'internal' },
        { ...log, message: 'AWS_SECRET_ACCESS_KEY=hidden' },
      ],
      nextToken: 'internal',
    }
  })
  const [ecs, logs] = tools
  assert.deepEqual(ecs!.definition.resource, {
    connection: { integration: 'aws', id: target.accountId },
    id: 'ecs/us-east-1/staging/api',
  })
  assert.equal(logs!.definition.resource.id, 'logs/us-east-1//ecs/staging')
  assert.deepEqual(await ecs!.prepare({})(signal), {
    service: 'api',
    status: 'ACTIVE',
    running: 1,
    desired: 2,
    events: state.events,
    truncated: false,
  })
  assert.deepEqual(await logs!.prepare({})(signal), {
    events: [log, { ...log, message: '[redacted]' }],
    truncated: true,
  })
  const [, service, , page] = calls
  assert.deepEqual(
    calls.map((args) => args[0]),
    ['sts', 'ecs', 'sts', 'logs'],
  )
  assert.deepEqual(service, [
    'ecs',
    'describe-services',
    '--cluster',
    'arn:aws:ecs:us-east-1:123456789012:cluster/staging',
    '--services',
    'arn:aws:ecs:us-east-1:123456789012:service/staging/api',
  ])
  assert.deepEqual(page!.slice(0, 4), [
    'logs',
    'filter-log-events',
    '--log-group-identifier',
    'arn:aws:logs:us-east-1:123456789012:log-group:/ecs/staging',
  ])
  assert.equal(Number(page![7]) - Number(page![5]), 900000)
  assert.deepEqual(page!.slice(-3), ['--limit', '10', '--no-paginate'])
})

test('AWS never queries another account, accepts CLI overrides or treats access errors as an empty page', async () => {
  for (const invalid of [
    { accountId: '123' },
    { profile: '--debug' },
    { region: 'us-east-1:other' },
    { logGroup: '*' },
  ])
    assert.throws(() => awsTools({ ...target, ...invalid }))
  let requests = 0
  let caller = '000000000000'
  let response: unknown = { events: [] }
  const [ecs, logs] = awsTools(target, async (_, args) => {
    if (args[0] === 'sts') return { Account: caller }
    requests++
    return response
  })
  assert.throws(() => logs!.prepare({ logGroup: '/ecs/production' }))
  await assert.rejects(ecs!.prepare({})(signal), /account/)
  await assert.rejects(logs!.prepare({})(signal), /account/)
  assert.equal(requests, 0)
  caller = identity.Account
  assert.deepEqual(await logs!.prepare({})(signal), { events: [], truncated: false })
  response = { error: 'denied' }
  await assert.rejects(logs!.prepare({})(signal))
  response = { services: [], failures: [{ reason: 'MISSING' }] }
  await assert.rejects(ecs!.prepare({})(signal))
  response = { services: [{ ...state, serviceName: 'other' }], failures: [] }
  await assert.rejects(ecs!.prepare({})(signal), /service/)
  await assert.rejects(logs!.prepare({})(AbortSignal.abort()), { name: 'AbortError' })
})
