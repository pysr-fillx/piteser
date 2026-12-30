import { z } from 'zod'
import { bot, id, model } from '../contracts.ts'
import { projectKey } from '../projects.ts'
import { timelineRun } from '../timeline.ts'
import { routingResult } from './classification.ts'
import { workItem, workRef } from './work.ts'

const count = z.int().nonnegative()
export const assignmentPageSize = 8
export const callLimit = 12
export const agentsQuery = z.strictObject({
  id: id.optional(),
  scope: z.enum(['open', 'attention', 'closed']).optional(),
  offset: count.optional(),
})

// A retired identity can still have historical work. Only the active roster
// can supply a current role, project membership or a configured model.
const profile = z.strictObject({
  id,
  name: z.string().min(1).max(32),
  position: z.enum(['coordinator', 'specialist', 'former']),
  projects: z.array(projectKey),
  route: model.extend({ available: z.boolean() }).optional(),
  open: count,
  active: count,
  attention: count,
  closed: count,
})
const assignment = workItem
  .pick({
    kind: true,
    id: true,
    title: true,
    status: true,
    source: true,
    updatedAt: true,
    project: true,
  })
  .extend({ role: workItem.shape.agents.element.shape.role, peers: workItem.shape.agents })

const execution = z.strictObject({
  revision: timelineRun.shape.revision,
  runId: id,
  index: count,
  work: workRef,
  title: workItem.shape.title,
  call: timelineRun.shape.calls.element.extend({ routing: routingResult.optional() }),
})
const detail = z.strictObject({
  id,
  responsibility: bot.shape.role.optional(),
  tools: z.array(z.strictObject({ id, label: z.string(), mode: z.string() })),
  assignments: z.array(assignment).max(assignmentPageSize),
  matching: count,
  calls: z.array(execution).max(callLimit),
})
export const agentsResult = z.strictObject({
  revision: count,
  observedAt: count,
  agents: z.array(profile),
  selected: detail.nullable(),
})

export type AgentsQuery = z.infer<typeof agentsQuery>
export type AgentsResult = z.infer<typeof agentsResult>
export type AgentProfile = z.infer<typeof profile>
export type AgentDetail = z.infer<typeof detail>
export type AgentAssignment = z.infer<typeof assignment>
export type AgentExecution = z.infer<typeof execution>
