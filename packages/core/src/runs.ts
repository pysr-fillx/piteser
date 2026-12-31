import { z } from 'zod'
import { repositoryName } from './github.ts'
import { workAgentId } from './participation.ts'
import { definition } from './work.ts'

const id = z.int().positive()
const at = z.int().nonnegative()
export const runTaskLimit = 4000
const text = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .refine((value) => !value.includes('\0'))
const task = text(runTaskLimit)
const commit = z.string().regex(/^[0-9a-f]{40}$/)
// Participation grants eligibility. Only the host sets the execution model.
export const defaultRunModel = 'gpt-6.3-astra'
export const runModel = z
  .string()
  .max(120)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/+-]*$/)
export const runReasoningEffort = 'xhigh'
export const maxRunAttempts = 3

// Only the separate host verifier can supply an outcome. Each passing check
// has to cover the full list of criteria in the original order.
export const runCheck = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('passed'), evidence: z.array(text(140)).min(1).max(12) }),
  z.strictObject({ status: z.literal('retry'), feedback: text(800) }),
  z.strictObject({ status: z.literal('blocked'), feedback: text(800) }),
])
export type RunCheck = z.infer<typeof runCheck>

export const runBrief = definition.pick({ objective: true, acceptanceCriteria: true }).extend({
  notes: z.array(text(500)).max(6),
})
export type RunBrief = z.infer<typeof runBrief>

const target = { commandId: z.uuid(), id, version: id }

// The API only accepts manual starts and cancellations. Project automation
// runs inside the host and cannot be requested through a model response.
export const runCommand = z.discriminatedUnion('action', [
  z.strictObject({
    ...target,
    action: z.literal('start'),
    agentId: workAgentId,
    task,
    decisionId: id,
    expectedBase: commit,
    expectedModel: runModel,
  }),
  z.strictObject({ ...target, action: z.literal('cancel'), runId: id }),
])
export type RunCommand = z.infer<typeof runCommand>

export const pullTarget = z.strictObject({
  repository: repositoryName,
  baseBranch: z
    .string()
    .min(1)
    .max(200)
    .refine(
      (name) =>
        !name.startsWith('-') &&
        !name.includes('..') &&
        name
          .split('/')
          .every((s) => /^[\w-][\w.-]*$/.test(s) && !s.endsWith('.') && !s.endsWith('.lock')),
    ),
})
export const runPullRequest = pullTarget.extend({
  branch: z.string().regex(/^piteser\/work-\d+-v\d+$/),
  commit,
  number: id.nullable(),
})
export type RunPullRequest = z.infer<typeof runPullRequest>
export const pullUrl = (pull: RunPullRequest) =>
  'https://github.com/' + pull.repository + '/pull/' + pull.number

export const workRun = z.object({
  id,
  workId: id,
  workVersion: id,
  agentId: workAgentId,
  model: runModel.nullable(),
  task,
  status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']),
  createdAt: at,
  startedAt: at.nullable(),
  finishedAt: at.nullable(),
  baseCommit: commit.nullable(),
  worktree: z
    .string()
    .regex(/^run-[a-zA-Z0-9]{6}\/checkout$/)
    .nullable(),
  summary: text(2000).nullable(),
  files: z.array(z.string().min(1).max(512)).max(50),
  checks: z.array(runCheck).max(maxRunAttempts).nullable(),
  pullRequest: runPullRequest.nullable().default(null),
})
export type WorkRun = z.infer<typeof workRun>
export const runState = z.object({
  enabled: z.boolean(),
  automatic: z.boolean(),
  destination: pullTarget.nullable().default(null),
  baseCommit: commit.nullable(),
  model: runModel.nullable(),
  items: z.array(workRun),
})
export const runInput = z.strictObject({
  runId: id,
  workId: id,
  workVersion: id,
  agentId: workAgentId,
  task,
  baseCommit: commit,
  model: runModel,
  reasoningEffort: z.literal(runReasoningEffort),
  automation: runBrief
    .extend({
      attempt: id.max(maxRunAttempts),
      feedback: text(800).nullable(),
    })
    .optional(),
})
export const runResult = z.strictObject({
  model: runModel,
  summary: workRun.shape.summary.unwrap(),
})

export const activeRun = (run: WorkRun) => run.status === 'queued' || run.status === 'running'
