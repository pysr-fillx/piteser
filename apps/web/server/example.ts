import { readJournal } from './read.ts'
import { sampleAgent } from '../agents.ts'
import type { AgentModel } from '@piteser/core/runner'
import { createPlatform } from '../../bot/src/platform.ts'
import { automate } from '../../bot/src/automation/cli.ts'
import type { Command } from '../../bot/src/tools/command.ts'

const repository = 'example/staging-api'
const accountId = '123456789012'
const region = 'us-east-1'
const alarmName = 'Staging target health'
const api = 'https://api.github.com/repos/' + repository
const failure = {
  id: 1842,
  name: 'Deploy staging',
  head_sha: 'ad1bcfe'.padEnd(40, '0'),
  repository: { full_name: repository },
  status: 'completed',
  conclusion: 'failure',
  run_attempt: 1,
}

// Both the command adapter and the model are scripted. The demo still uses
// the real registry, policy evaluation, runner, SQLite receipts and adapters.
export const exampleCommand: Command = async (program, args) => {
  if (program === 'aws') {
    if (args[0] === 'sts') return { Account: accountId }
    if (args[0] === 'ecs')
      return {
        services: [
          {
            serviceName: 'api',
            status: 'ACTIVE',
            desiredCount: 2,
            runningCount: 1,
            events: [{ message: 'Health checks failed on port 8080.' }],
          },
        ],
        failures: [],
      }
    if (args[0] === 'logs')
      return {
        events: [
          { timestamp: Date.now() - 90_000, message: 'HTTP server listening on port 3000.' },
        ],
      }
  }
  const path = args[1] ?? ''
  if (path.includes('/jobs?'))
    return {
      total_count: 1,
      jobs: [
        {
          id: 24,
          name: 'Deploy',
          url: api + '/actions/jobs/24',
          status: 'completed',
          conclusion: 'failure',
          steps: [{ name: 'Wait for service stability', conclusion: 'failure' }],
        },
      ],
    }
  if (path.includes('/check-runs?'))
    return {
      total_count: 1,
      check_runs: [
        {
          id: 23,
          url: api + '/check-runs/23',
          name: 'Build',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    }
  if (path.includes('/runs?')) return { total_count: 1, workflow_runs: [failure] }
  if (path.endsWith('/actions/runs/1842')) return failure
  if (path.endsWith('/actions/runs/1842/rerun-failed-jobs')) return null
  throw new Error('Unknown sample command')
}

const model: AgentModel = async ({ steps, tools }) => {
  if (tools.every((tool) => tool.name.startsWith('slack_'))) {
    if (!steps.length) return { id: 'thread', call: { name: 'slack_read_thread', input: {} } }
    return {
      answer: steps[0]!.result.ok
        ? 'The team wants feedback on the updated onboarding mockups, especially the new navigation.'
        : 'The sample thread could not be read.',
    }
  }
  const calls = [
    { name: 'github_runs', input: {} },
    { name: 'github_failed_jobs', input: { runId: 1842 } },
    { name: 'aws_service_events', input: {} },
    { name: 'aws_logs', input: {} },
  ].filter((call) => tools.some((tool) => tool.name === call.name))
  const call = calls[steps.length]
  if (call) return { id: 'sample-' + steps.length, call }
  if (steps.some((step) => !step.result.ok))
    return { answer: 'A sample read failed. Check the activity log.' }
  if (tools.every((tool) => tool.name.startsWith('github_')))
    return {
      answer: 'Run #1842 failed in the Deploy job at the “Wait for service stability” step.',
    }
  if (steps.length < 4)
    return {
      answer:
        'Run #1842 failed while waiting for the staging service to stabilize. Logs are outside this automation’s grants.',
    }
  return {
    answer:
      'Run #1842 failed while waiting for the staging service to stabilize. One of two tasks is running.\n\nECS checked port 8080, but the application log shows a listener on port 3000. Check the target group and container port mapping before retrying.',
  }
}

const readers = { private: ['owner', 'investigator', 'monitor'] }
const owner = { private: ['owner', 'investigator'] }
export function examplePlatform(directory: string) {
  const threadId = readJournal(
    directory,
    (db) =>
      db
        .prepare("SELECT thread_id FROM events WHERE source='slack' AND event_id='EvSample342'")
        .get()?.thread_id,
  )
  const platform = createPlatform(
    directory,
    {
      github: { repository, read: readers, automate: true, retry: true },
      aws: {
        target: {
          accountId,
          profile: 'sample',
          region,
          cluster: 'staging',
          service: 'api',
          logGroup: '/ecs/staging-api',
        },
        service: readers,
        logs: owner,
        alarmName,
      },
      slack: {
        accountId: 'TTEST:ATEST',
        channelId: 'CDESIGN',
        threadId: String(threadId ?? 'missing'),
        read: { ...owner, channel: ['owner', 'investigator'] },
      },
      telegram: { accountId: '12', channelId: '42', threadId: '7', read: { private: ['owner'] } },
    },
    model,
    exampleCommand,
  )
  // The two extra profiles exist only on the synthetic platform. Copy one
  // private read role each, leaving all channel and approval grants unchanged.
  const { policy } = platform
  const roles = { workflow: 'CI reader', thread: 'Slack reader' } as const
  const bindings = sampleAgent.options.flatMap((principalId) =>
    policy.bindings
      .filter(
        (binding) =>
          binding.principalId === 'investigator' &&
          binding.roleId === roles[principalId] &&
          binding.audiences.includes('private'),
      )
      .map((binding) => ({ ...binding, principalId, audiences: ['private'] as const })),
  )
  return {
    ...platform,
    policy: {
      ...policy,
      principals: [
        ...policy.principals,
        ...sampleAgent.options.map((id) => ({ id, kind: 'agent' as const })),
      ],
      bindings: [...policy.bindings, ...bindings],
    },
  }
}

export async function seedOperations(directory: string) {
  const platform = examplePlatform(directory)
  await automate(platform, {
    mode: 'receive',
    payload: {
      source: 'aws.cloudwatch',
      'detail-type': 'CloudWatch Alarm State Change',
      id: '11111111-2222-4333-8444-555555555555',
      account: accountId,
      region,
      detail: { alarmName, state: { value: 'ALARM' } },
    },
  })
  await automate(platform, {
    mode: 'receive',
    payload: { action: 'completed', repository: failure.repository, workflow_run: failure },
  })
}
