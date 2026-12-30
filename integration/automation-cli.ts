import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ToolAudit } from '@piteser/core/audit'
import { automate } from '../apps/bot/src/automation/cli.ts'
import { AutomationQueue } from '../apps/bot/src/automation/queue.ts'
import { createPlatform } from '../apps/bot/src/platform.ts'

const read = { private: ['investigator', 'monitor'] }
const github = { repository: 'example/api', read, automate: true }
const target = {
  profile: 'staging-read',
  accountId: '123456789012',
  region: 'us-east-1',
  cluster: 'staging',
  service: 'api',
  logGroup: '/ecs/staging/api',
}
const settings = {
  github,
  aws: { target, service: read, logs: { private: [] }, alarmName: 'api-errors', automate: true },
  telegram: { accountId: '1', channelId: '2', threadId: 'main', read },
  slack: { accountId: 'T:A', channelId: 'C1', threadId: '123.456', read },
}
function receive(id: number) {
  return {
    mode: 'receive',
    payload: {
      action: 'completed',
      repository: { full_name: github.repository },
      workflow_run: { id, status: 'completed', conclusion: 'failure', title: 'private-title' },
    },
  } as const
}
const alarm = {
  mode: 'receive',
  payload: {
    source: 'aws.cloudwatch',
    'detail-type': 'CloudWatch Alarm State Change',
    id: '11111111-2222-4333-8444-555555555555',
    account: target.accountId,
    region: target.region,
    detail: { alarmName: settings.aws.alarmName, state: { value: 'ALARM' } },
  },
} as const

test('the operator command accepts one bounded delivery without printing its contents', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-operator-'))
  t.after(() => rm(directory, { force: true, recursive: true }))
  await writeFile(join(directory, 'tools.json'), JSON.stringify({ github }))
  const command = (input: string, enabled = true, args: string[] = []) =>
    spawnSync(process.execPath, ['apps/bot/src/automation/cli.ts', ...args], {
      env: { PITESER_DATA_DIR: directory, PITESER_TOOLS: enabled ? 'on' : 'off' },
      input,
      encoding: 'utf8',
      timeout: 5000,
    })
  const payload = JSON.stringify(receive(1).payload)
  for (const response of [
    command(payload, false),
    command(payload, true, ['unexpected']),
    command(payload + payload),
    command(' '.repeat(1_048_576) + payload),
    command('', true, ['drain']),
  ]) {
    assert.equal(response.status, 1)
    assert.doesNotMatch(response.stdout + response.stderr, /private-title|example\/api/)
  }
  assert.deepEqual(JSON.parse(command('{}').stdout), {
    outcome: 'ignored',
    attempted: 0,
    failed: 0,
  })
  assert.deepEqual(JSON.parse(command(payload).stdout), {
    outcome: 'queued',
    attempted: 0,
    failed: 0,
  })
  assert.deepEqual(JSON.parse(command(payload).stdout), {
    outcome: 'duplicate',
    attempted: 0,
    failed: 0,
  })
})

test('only fresh events or an explicit drain start private service runs using authorized read tools', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-worker-'))
  t.after(() => rm(directory, { force: true, recursive: true }))
  const queue = new AutomationQueue(directory)
  const audit = new ToolAudit(directory)
  t.after(() => {
    queue.close()
    audit.close()
  })
  const commands: string[] = []
  const prompts: string[] = []
  const platform = createPlatform(
    directory,
    settings,
    async ({ prompt, tools, steps }) => {
      if (steps.length) {
        assert.equal(steps[0]?.result.ok, true)
        return { answer: 'Private report' }
      }
      prompts.push(prompt)
      const names = tools.map((tool) => tool.name)
      assert.ok(names.includes('github_failed_jobs'))
      assert.ok(names.includes('aws_service_events'))
      assert.equal(names.length, 4)
      return {
        id: 'read',
        call: prompt.includes('CloudWatch')
          ? { name: 'aws_service_events', input: {} }
          : { name: 'github_failed_jobs', input: { runId: 2 } },
      }
    },
    async (program, args) => {
      commands.push(program + ' ' + args[0])
      if (program === 'gh') return { total_count: 0, jobs: [] }
      if (args[0] === 'sts') return { Account: target.accountId }
      return {
        failures: [],
        services: [
          {
            serviceName: target.service,
            status: 'ACTIVE',
            runningCount: 1,
            desiredCount: 1,
            events: [],
          },
        ],
      }
    },
  )
  const offline = createPlatform(directory, settings)
  assert.equal((await automate(offline, receive(1))).outcome, 'queued')
  assert.equal((await automate(platform, receive(1))).outcome, 'duplicate')
  assert.equal((await automate(platform, receive(2))).attempted, 1)
  assert.equal(queue.recent()[1]?.status, 'queued')
  assert.equal((await automate(platform, alarm)).attempted, 1)
  assert.equal((await automate(platform, { mode: 'drain' })).attempted, 1)
  assert.equal((await automate(platform, { mode: 'drain' })).attempted, 0)
  assert.match(prompts[0]!, /run 2/)
  assert.match(prompts[1]!, /CloudWatch/)
  assert.match(prompts[2]!, /run 1/)
  assert.doesNotMatch(JSON.stringify(prompts), /private-title/)
  assert.deepEqual(commands, ['gh api', 'aws sts', 'aws ecs', 'gh api'])
  assert.ok(queue.recent().every((record) => record.report === 'Private report'))
  assert.equal(audit.recent().length, 3)
  assert.ok(
    audit.recent().every((entry) => entry.actorId === 'monitor' && entry.audience === 'private'),
  )
})

test('automation defaults off and cannot borrow personal grants from the owner', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-scope-'))
  t.after(() => rm(directory, { force: true, recursive: true }))
  const queue = new AutomationQueue(directory)
  t.after(() => queue.close())
  let requests = 0
  const model = async () => {
    requests++
    return { answer: 'unexpected' }
  }
  const passive = createPlatform(
    directory,
    { github: { repository: github.repository, read } },
    model,
  )
  assert.equal((await automate(passive, receive(1))).attempted, 0)
  const personal = createPlatform(
    directory,
    {
      ...settings,
      github: { ...github, read: { private: ['owner', 'investigator'] } },
    },
    model,
  )
  assert.equal((await automate(personal, receive(2))).failed, 1)
  assert.equal((await automate(personal, { mode: 'drain' })).attempted, 0)
  assert.equal(requests, 0)
  assert.deepEqual(
    queue.recent().map((row) => row.status),
    ['failed', 'received'],
  )
})
