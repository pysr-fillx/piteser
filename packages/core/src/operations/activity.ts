import { z } from 'zod'
import { activityType, activityStage, activityPageSize } from './events.ts'
import { deliveryObservation, id, service } from '../contracts.ts'
import { timelineRun } from '../timeline.ts'
import { classificationCall } from './classification.ts'
import { workItem, workRef, workSource } from './work.ts'

export { activityPageSize }
export { activityEvents, activityStage, type ActivityStage, type ActivityType } from './events.ts'
export const activityQuery = z
  .strictObject({
    work: workRef.optional(),
    stage: activityStage.optional(),
    source: workSource.optional(),
    before: z.int().positive().optional(),
    attempt: id.optional(),
  })
  .refine(
    ({ attempt, work, stage, before }) => !attempt || (!!work && stage === 'delivery' && !before),
  )
export type ActivityQuery = z.infer<typeof activityQuery>

const count = z.int().nonnegative()
const run = timelineRun
  .pick({ startedAt: true, finishedAt: true, status: true, calls: true })
  .strict()
const entry = z.strictObject({
  revision: z.int().positive(),
  at: count,
  type: activityType,
  work: workRef,
  source: workSource,
  intake: workItem.shape.intake,
  run: run.optional(),
  classification: classificationCall.optional(),
  observation: deliveryObservation.optional(),
  action: z.enum(['search', 'memory', 'delegate', 'task']).optional(),
  service: service.optional(),
})

// The Work title can be a copy of the original prompt. Use only scoped
// references here. The owner can open the source in Intake to read its text.
const selection = workItem
  .pick({
    kind: true,
    id: true,
    source: true,
    status: true,
    detail: true,
    delivery: true,
    agents: true,
    intake: true,
    automation: true,
  })
  .extend({ routing: z.string().max(300).optional() })
export const activityResult = z.strictObject({
  revision: count,
  selected: selection.nullable(),
  entries: z.array(entry).max(activityPageSize),
  next: z.int().positive().optional(),
  summary: z.strictObject({
    runs: count,
    finished: count,
    failed: count,
    meanMs: count.optional(),
    calls: count,
    metered: count,
    tokens: count,
  }),
})

export type ActivityEntry = z.infer<typeof entry>
export type ActivitySelection = z.infer<typeof selection>
export type ActivityResult = z.infer<typeof activityResult>
