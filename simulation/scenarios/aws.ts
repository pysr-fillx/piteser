import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createIngestor } from '@piteser/core'
import { awsProgress, type AwsStream } from '@piteser/core/aws'
import type { RunCli } from '@piteser/core/cli'
import { createAwsConnector, readAwsSettings } from '@piteser/aws'
import { EventStore } from '../../apps/bot/src/store.ts'
import { snapshot } from '../../apps/web/contract.ts'
import { messagesApi } from '../../apps/web/server/app.ts'
import { scenario } from '../harness.ts'

export default scenario('aws', async (sim) => {
  const profile = 'demo'
  const region = 'us-east-1'
  const account = '123456789012'
  const start = sim.now()
  const stamp = new Date(start - 5000).toISOString().replace('Z', '+00:00')
  const settings = readAwsSettings({ PITESER_AWS_TARGETS: 'demo@*,demo@us-east-1' })!
  const requests: string[][] = []
  const errors: string[] = []
  const api = messagesApi(sim.directory)
  const get = (path: string) =>
    api.request('http://localhost/api/' + path, { headers: { 'x-piteser': 'messages' } })
  async function read(query = '', source = 'aws') {
    const res = await get(source + query)
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.doesNotMatch(
      JSON.stringify(body),
      /never-export|NextToken|requestParameters|responseElements|"at":/,
    )
    const data = snapshot.parse(body)
    sim.step('snapshot', data)
    return data
  }

  const row = {
    EventId: 'one',
    EventName: 'StartSession',
    EventTime: stamp,
    EventSource: 'ssm.amazonaws.com',
    ReadOnly: 'false',
    Username: 'operator',
    AccessKeyId: 'never-export',
    CloudTrailEvent: JSON.stringify({
      requestParameters: { target: 'i-worker', parameters: { command: ['never-export'] } },
      responseElements: { tokenValue: 'never-export', streamUrl: 'never-export' },
    }),
  }
  const cluster = 'arn:aws:ecs:' + region + ':' + account + ':cluster/site'
  const service = cluster.replace('cluster/', 'service/') + '/api'
  let interrupted = true
  let denied = true
  const times: number[] = []
  const run: RunCli = async (command, args) => {
    const option = (flag: string) =>
      args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined
    const response = (body: unknown) => ({ stdout: JSON.stringify(body) })
    requests.push([command, ...args])
    sim.step('AWS CLI', args)
    switch (args[1]) {
      case 'describe-regions':
        return response([region])
      case 'get-caller-identity':
        return response(account)
      case 'lookup-events': {
        times.push(sim.now())
        if (option('--event-category') === 'insight') {
          if (denied) return { denied: true, failed: true, stdout: 'never-export' }
          return response({
            Events: [
              {
                EventId: 'spike',
                EventName: 'PutObject',
                EventTime: stamp,
                EventSource: 's3.amazonaws.com',
              },
            ],
          })
        }
        if (!option('--starting-token')) return response({ Events: [row], NextToken: 'second' })
        if (interrupted) return { failed: true, stdout: 'never-export' }
        return response({
          Events: [
            {
              ...row,
              EventId: 'denied',
              CloudTrailEvent: JSON.stringify({
                errorCode: 'AccessDenied',
                requestParameters: { target: 'i-test' },
              }),
            },
            {
              EventId: 'two',
              EventName: 'CreateQueue',
              EventSource: 'sqs.amazonaws.com',
              EventTime: start / 1000,
              Resources: [{ ResourceName: 'work' }],
            },
            {
              EventId: 'three',
              EventName: 'ListBuckets',
              EventSource: 's3.amazonaws.com',
              ReadOnly: 'true',
              EventTime: stamp,
            },
          ],
        })
      }
      case 'describe-sessions': {
        const active = option('--state') === 'Active'
        return response({
          Sessions: [
            {
              SessionId: 'never-export',
              Target: 'i-worker',
              Owner: 'operator',
              Status: active ? 'Connected' : 'Terminated',
              OutputUrl: { S3OutputUrl: 'never-export' },
              StartDate: new Date(start - 600_000).toISOString(),
              EndDate: active ? null : stamp,
            },
          ],
        })
      }
      case 'describe-alarm-history':
        return response({
          AlarmHistoryItems: [
            {
              AlarmName: 'High latency',
              HistoryItemType: 'StateUpdate',
              Timestamp: stamp,
              HistoryData: JSON.stringify({
                newState: { stateValue: 'ALARM', stateReason: 'never-export' },
              }),
            },
          ],
        })
      case 'list-clusters':
        return response({ clusterArns: [cluster] })
      case 'list-services':
        return response({ serviceArns: [service] })
      case 'describe-services':
        return response({
          services: [
            {
              name: 'api',
              events: [
                { id: 'ready', createdAt: stamp, message: 'service stable' },
                { id: 'old', createdAt: (start - 86400000) / 1000, message: 'never-export' },
              ],
            },
          ],
          failures: [],
        })
      default:
        throw new Error('Unexpected command')
    }
  }
  function open() {
    const store = new EventStore(sim.directory)
    const checkpoints = store.checkpoints('aws')
    const sink = createIngestor(store.append)
    const connector = createAwsConnector(settings, { run, report: (line) => errors.push(line) })
    return {
      start: () => connector.start(sink.ingest, checkpoints),
      progress: (name: AwsStream) =>
        awsProgress.parse(checkpoints.read(account, region, profile + '/' + name)),
      async close() {
        await connector.stop()
        sim.step('counts', sink.counts)
        store.close()
      },
    }
  }
  const first = open()
  try {
    await first.start()
    await sim.advance(0)
    await sim.advance(550)
    await sim.advance(550)
    assert.deepEqual(times, [start, start + 550, start + 1100])
    assert.equal(first.progress('insight').status, 'denied')
    assert.equal(first.progress('management').status, 'failed')
    assert.equal(first.progress('alarms').status, 'ok')
    const initial = await read()
    assert.equal(initial.awsFeeds?.length, 6)
    assert.equal(initial.messages.length, 5)
    assert.equal(initial.messages.find((r) => r.kind === 'aws_alarm')?.aws?.status, 'ALARM')
    assert.equal(initial.messages.find((r) => r.kind === 'aws_ecs')?.text, 'service stable')
    assert.equal((await read('?kind=aws_session')).messages.length, 3)
    assert.equal((await read('?q=StartSession')).messages[0]?.aws?.resources[0], 'i-worker')
    assert.equal((await read('?target=123456789012%40us-west-2')).messages.length, 0)
    assert.equal((await read('?target=123456789012%40us-east-1&q=i-worker')).messages.length, 3)
    assert.equal((await read('?kind=aws_session', 'all')).messages.length, 3)
    assert.equal((await read('', 'all')).awsFeeds, undefined)
    for (const path of [
      'aws?kind=issue',
      'github?kind=aws_session',
      'aws?repo=one%2Ftwo',
      'aws?target=demo',
      'slack?target=123456789012%40us-east-1',
    ])
      assert.equal((await get(path)).status, 400)
    assert.equal(errors.length, 2)
    const pending = first.progress('management').at
    interrupted = false
    const db = new DatabaseSync(join(sim.directory, 'events.sqlite'))
    try {
      db.exec(
        "CREATE TRIGGER fail BEFORE INSERT ON events WHEN NEW.message_id='two' BEGIN SELECT RAISE(ABORT,'never-export'); END",
      )
      await sim.advance(90_000)
      await sim.advance(550)
      assert.equal(first.progress('management').at, pending)
      assert.equal(first.progress('management').status, 'failed')
      assert.equal(first.progress('active').at, start + 91_100)
      db.exec('DROP TRIGGER fail')
    } finally {
      db.close()
    }
  } finally {
    await first.close()
  }

  await sim.advance(90_000)
  const second = open()
  try {
    await second.start()
    await sim.advance(0)
    await sim.advance(550)
    assert.equal(second.progress('management').status, 'ok')
    const calls = requests.filter(
      (args) => args[2] === 'lookup-events' && !args.includes('--event-category'),
    )
    assert.equal(calls.length, 6)
    for (const [index, args] of calls.entries()) {
      assert.equal(
        args[args.indexOf('--start-time') + 1],
        new Date(start - 3600_000).toISOString().replace('.000', ''),
      )
      assert.equal(args.includes('--lookup-attributes'), false)
      assert.equal(args.includes('second'), index % 2 === 1)
    }
    assert.equal(requests.filter((args) => args.includes('--event-category')).length, 1)
    const data = await read()
    assert.equal(data.messages.length, 8)
    assert.equal(
      data.messages.find((r) => r.messageId === 'denied')?.aws?.errorCode,
      'AccessDenied',
    )
    assert.equal(data.messages.find((r) => r.messageId === 'three')?.aws?.readOnly, true)
    assert.equal((await read('?q=work&kind=aws_api')).messages[0]?.text, 'CreateQueue')
    denied = false
    await sim.advance(900_000)
    await sim.advance(550)
    await sim.advance(550)
    assert.equal(second.progress('insight').status, 'ok')
    assert.equal((await read('?kind=aws_insight')).messages.length, 1)
    assert.equal(errors.length, 3)
    assert.doesNotMatch(JSON.stringify(errors), /never-export/)
    for (const args of requests) {
      assert.equal(args[0], 'aws')
      assert.equal(args[args.indexOf('--profile') + 1], profile)
      if (!['describe-regions', 'get-caller-identity'].includes(args[2]!))
        assert.equal(args[args.indexOf('--region') + 1], region)
      assert.ok(!args.includes('start-session'))
    }
    const db = new DatabaseSync(join(sim.directory, 'events.sqlite'), { readOnly: true })
    try {
      assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM events').all()), /never-export/)
    } finally {
      db.close()
    }
  } finally {
    await second.close()
  }
})
