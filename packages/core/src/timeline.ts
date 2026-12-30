import { z } from 'zod'
import { id, model, type Workspace } from './contracts.ts'
import { activeTask } from './task-graph.ts'
import { slackVerification } from './slack-verification.ts'

export function activeRuns(state: Pick<Workspace, 'threads' | 'discussions' | 'tasks'>) {
  return (
    state.threads.filter((t) => t.running).length +
    state.discussions.filter((post) => post.running).length +
    state.tasks.filter(activeTask).length
  )
}

const count = z.int().nonnegative()
export const tokenUsage = z.object({ input: count, output: count, total: count })
export type TokenUsage = z.infer<typeof tokenUsage>

const call = model.extend({
  // Historical calls and freeform Board participants can lack a stable ID.
  botId: id.optional(),
  startedAt: count,
  finishedAt: count.optional(),
  status: z.enum(['running', 'completed', 'failed', 'cancelled', 'interrupted']),
  usage: tokenUsage.optional(),
  evidence: z.object({
    files: count,
    memories: count,
    tasks: count,
    history: count,
    project: z.boolean(),
    projectBrief: z.boolean(),
    patch: z.boolean(),
    slack: z
      .union([slackVerification.options[0].shape.status, slackVerification.options[1].shape.status])
      .optional(),
  }),
})
export type ModelCall = z.infer<typeof call>
export const timelineRun = z.object({
  revision: z.int().positive(),
  kind: z.enum(['thread', 'discussion', 'task']),
  id,
  runId: id,
  startedAt: count,
  finishedAt: count.optional(),
  status: z.enum(['running', 'completed', 'failed', 'cancelled']),
  calls: z.array(call).max(12),
})
export type TimelineRun = z.infer<typeof timelineRun>
export const timelineRequest = z.strictObject({ before: z.int().positive().optional() })
export type TimelinePage = { runs: TimelineRun[]; next?: number }
