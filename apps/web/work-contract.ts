import { z } from 'zod'
import { priority, sourceRole, work, workStatus } from '@piteser/core/work'
import { decisionEntry, participation, workAgentId } from '@piteser/core/participation'
import { discussionState } from '@piteser/core/discussion'
import { runState } from '@piteser/core/runs'
import { request, requestStatus } from '@piteser/core/request'
import { receipt, snapshot, source } from './contract.ts'

export const workFilter = z.enum(['all', ...workStatus.options, 'followup'])
export const workQuery = z.strictObject({
  filter: workFilter.default('all'),
  q: z.string().trim().max(200).default(''),
  event: z.coerce.number().int().positive().optional(),
  offset: z.coerce.number().int().nonnegative().default(0),
})
export type WorkFilter = z.infer<typeof workFilter>
const count = z.int().nonnegative()
const row = z.object({
  id: z.int().positive(),
  version: z.int().positive(),
  title: z.string(),
  priority,
  project: z.string().nullable(),
  status: workStatus,
  updatedAt: count,
  sources: z.array(source),
  joined: count,
  pending: count,
  requests: count,
})
export type WorkRow = z.infer<typeof row>
export const workList = z.object({
  now: count,
  sample: z.boolean(),
  counts: z.record(workFilter, count),
  rows: z.array(row),
  next: count.nullable(),
})
const assignment = z.object({
  project: z.string().nullable(),
  focus: z.string().nullable(),
  model: z.string(),
  local: z.boolean(),
})
export const recentDecision = decisionEntry.pick({ at: true, action: true }).extend({
  workId: z.int().positive(),
  title: z.string(),
  project: z.string().nullable(),
})
export const workDirectory = z.object({
  sample: z.boolean(),
  discussionEnabled: z.boolean(),
  defaultProjects: z.array(z.string()),
  agents: z.array(
    z.object({
      id: workAgentId,
      assignments: z.array(assignment),
      recent: z.array(recentDecision),
    }),
  ),
})
export type WorkDirectory = z.infer<typeof workDirectory>
export const workDetail = z.object({
  item: work,
  discussion: discussionState,
  runs: runState,
  agents: z.array(
    assignment.extend({
      id: workAgentId,
      name: z.string(),
      instructions: z.string(),
      participation: participation.nullable(),
      history: z.array(decisionEntry),
    }),
  ),
  sample: snapshot.shape.sample,
  requests: z.array(request),
  sources: z.array(
    z.object({
      id: z.int().positive().nullable(),
      role: sourceRole,
      linkedAt: count,
      event: receipt,
    }),
  ),
  history: z.array(
    z.object({
      version: z.int().positive(),
      at: count,
      note: z.string(),
      detail: z.string().nullable(),
      evidence: z.string().nullable(),
    }),
  ),
})
export type WorkDetail = z.infer<typeof workDetail>

export const requestFilter = z.enum(['all', 'unassigned', ...requestStatus.options])
export type RequestFilter = z.infer<typeof requestFilter>
export const requestQuery = workQuery.extend({ filter: requestFilter.default('all') })
export const requestList = z.object({
  sample: snapshot.shape.sample,
  counts: z.record(requestFilter, count),
  rows: z.array(
    request.extend({ senderLabel: z.string().nullable(), workTitle: z.string().nullable() }),
  ),
  next: count.nullable(),
})
export type RequestRow = z.infer<typeof requestList>['rows'][number]
export const requestDetail = z.object({
  item: request,
  intakeProject: z.string().optional(),
  event: receipt,
  sample: snapshot.shape.sample,
  workTitle: z.string().nullable(),
  history: z.array(z.object({ note: z.string(), snapshot: request })),
})
export type RequestDetail = z.infer<typeof requestDetail>
