import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readAwsSettings, checkAws } from '@piteser/aws'
import { awsClient, Denied } from '../packages/aws/src/client.ts'
import { collectors } from '../packages/aws/src/activity.ts'

test('AWS reads only opted-in profiles and regions, retaining case and removing duplicates', () => {
  assert.equal(readAwsSettings({ AWS_PROFILE: 'ambient', AWS_REGION: 'us-east-1' }), undefined)
  assert.deepEqual(
    readAwsSettings({ PITESER_AWS_TARGETS: 'Team@us-east-1, Team@us-east-1, ops@*' }),
    [
      { profile: 'Team', region: 'us-east-1' },
      { profile: 'ops', region: '*' },
    ],
  )
  for (const value of [
    '*',
    '@*',
    'default',
    'demo@',
    'demo@us-east-1,',
    '--debug@*',
    'a@../us-east-1',
    'demo@us east 1',
    'demo@us-east-1 --debug',
  ]) {
    assert.throws(() => readAwsSettings({ PITESER_AWS_TARGETS: value }), /PITESER_AWS_TARGETS/)
  }
})

test('AWS doctor reports unsuccessful or invalid identity checks without CLI output', async () => {
  for (const response of [{ stdout: 'never-export', failed: true }, { stdout: '"never-export"' }]) {
    await assert.rejects(
      checkAws([{ profile: 'test', region: 'us-east-1' }], async () => response),
      (error: Error) =>
        error.message.startsWith('AWS CLI verification failed') &&
        !error.message.includes('never-export'),
    )
  }
})

test('an inaccessible ECS cluster does not hide readable service events from the next one', async () => {
  const arn = 'arn:aws:ecs:us-east-1:123456789012:'
  const api = awsClient(
    { profile: 'demo', region: 'us-east-1' },
    new AbortController().signal,
    async (_, args) => {
      function reply(body: unknown) {
        return { stdout: JSON.stringify(body) }
      }
      if (args[1] === 'list-clusters')
        return reply({ clusterArns: [arn + 'cluster/other', arn + 'cluster/demo'] })
      if (args.includes(arn + 'cluster/other')) return { stdout: '', failed: true, denied: true }
      if (args[1] === 'list-services') return reply({ serviceArns: [arn + 'service/demo/api'] })
      if (args[1] === 'describe-services')
        return reply({
          services: [
            { name: 'api', events: [{ id: 'one', createdAt: 1, message: 'service started' }] },
          ],
        })
      throw new Error('Unexpected call')
    },
  )
  const events: string[] = []
  await assert.rejects(
    collectors.ecs(api, 0, 10_000, (event) => events.push(event.text)),
    Denied,
  )
  assert.deepEqual(events, ['service started'])
})

test('AWS all-profile preflight counts only verified pairs and skips unusable profile names', async () => {
  const calls: string[] = []
  const settings = readAwsSettings({ PITESER_AWS_TARGETS: '*@*' })!
  const result = await checkAws(settings, async (_, args) => {
    if (args[1] === 'list-profiles') return { stdout: 'default\n--debug\nexpired\nTeam\nTeam\n' }
    const profile = args[args.indexOf('--profile') + 1]!
    calls.push(profile)
    if (profile === 'expired') return { failed: true, stdout: 'never-log' }
    if (args[1] === 'describe-regions') return { stdout: '["us-east-1","eu-west-1"]' }
    return { stdout: '"123456789012"' }
  })
  assert.deepEqual(calls, ['default', 'default', 'expired', 'Team', 'Team'])
  assert.deepEqual(result, { profiles: 2, pairs: 4, unavailable: 2 })
  await assert.rejects(
    checkAws(settings, async () => ({ stdout: '' })),
    /AWS CLI verification failed/,
  )
})
