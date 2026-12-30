import { z } from 'zod'
import { eventRef, requestFields, requestStatus } from './request.ts'
export { eventRef, reference, type EventRef } from './request.ts'

// One outcome can answer several requests. Provider identities identify the
// original receipt, never the outcome or its audience.
const id = z.int().positive()
const text = (limit: number) => z.string().trim().min(1).max(limit)
export const priority = z.enum(['urgent', 'high', 'normal', 'low'])
export const workStatus = z.enum(['open', 'active', 'waiting', 'completed', 'cancelled'])
export const sourceRole = z.enum(['request', 'context', 'evidence'])
export type WorkStatus = z.infer<typeof workStatus>
export const definition = z.strictObject({
  title: text(180),
  objective: text(4000),
  acceptanceCriteria: z.array(text(500)).min(1).max(12),
  priority,
  project: text(80).optional(),
  owner: text(80).optional(),
  period: z
    .strictObject({ from: z.iso.date(), to: z.iso.date() })
    .refine(({ from, to }) => from <= to, 'End date must follow the start date.')
    .optional(),
})
export type WorkDefinition = z.infer<typeof definition>

export const workState = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('open') }),
  z.strictObject({ status: z.literal('active') }),
  z.strictObject({ status: z.literal('waiting'), reason: text(1000) }),
  z.strictObject({ status: z.literal('cancelled'), reason: text(1000) }),
  z.strictObject({ status: z.literal('completed'), summary: text(4000), evidence: text(2000) }),
])
export const work = z.object({
  id,
  version: id,
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
  definition,
  state: workState,
})
export type Work = z.infer<typeof work>
export const closed = (s: WorkStatus) => s === 'completed' || s === 'cancelled'

// A command ID represents one user action. A repeated command must never
// promote a receipt twice, but a new action may split it across outcomes.
const commandId = z.uuid()
const target = { commandId, id, version: id }
export const workCommand = z.discriminatedUnion('action', [
  z.strictObject({
    commandId,
    action: z.literal('create'),
    definition,
    origin: eventRef.optional(),
    request: requestFields.description,
    expectedResponse: requestFields.expectedResponse,
  }),
  z.strictObject({
    commandId,
    action: z.literal('fromRequest'),
    requestId: id,
    requestVersion: id,
    definition,
  }),
  z.strictObject({ ...target, action: z.literal('edit'), definition }),
  z.strictObject({ ...target, action: z.literal('transition'), state: workState }),
  z.strictObject({
    ...target,
    action: z.literal('link'),
    origin: eventRef,
    link: z.discriminatedUnion('role', [
      z.strictObject({ role: z.literal('request'), ...requestFields }),
      z.strictObject({ role: z.enum(['context', 'evidence']) }),
    ]),
  }),
  z.strictObject({ ...target, action: z.literal('unlink'), linkId: id }),
  z.strictObject({ ...target, action: z.literal('request'), requestId: id, status: requestStatus }),
])
export type WorkCommand = z.infer<typeof workCommand>

export function canTransition(from: WorkStatus, to: WorkStatus) {
  if (closed(from)) return to === 'open'
  return from !== to
}
