import { z } from 'zod'
import { workAgentId } from './participation.ts'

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
const target = { commandId: z.uuid(), id, version: id }

// The owner approves one specific task. Only the host can supply the checkout,
// commit and executable. No model response is a Run command.
export const runCommand = z.discriminatedUnion('action', [
  z.strictObject({
    ...target,
    action: z.literal('start'),
    agentId: workAgentId,
    task,
    decisionId: id,
    expectedBase: commit,
  }),
  z.strictObject({ ...target, action: z.literal('cancel'), runId: id }),
])
export type RunCommand = z.infer<typeof runCommand>

export const workRun = z.object({
  id,
  workId: id,
  workVersion: id,
  agentId: workAgentId,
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
})
export type WorkRun = z.infer<typeof workRun>
export const runState = z.object({
  enabled: z.boolean(),
  baseCommit: commit.nullable(),
  items: z.array(workRun),
})
export const activeRun = (run: WorkRun) => run.status === 'queued' || run.status === 'running'
