import { z } from 'zod'
import { sources } from './index.ts'

const id = z.int().positive()
export const eventRef = z.strictObject({
  source: z.enum(sources),
  accountId: z.string().min(1).max(256),
  eventId: z.string().min(1).max(256),
})
export type EventRef = z.infer<typeof eventRef>
export function reference({ source, accountId, eventId }: EventRef): EventRef {
  return { source, accountId, eventId }
}

export const requestStatus = z.enum(['proposed', 'accepted', 'fulfilled', 'declined', 'withdrawn'])
export type RequestStatus = z.infer<typeof requestStatus>
const next: Record<RequestStatus, readonly RequestStatus[]> = {
  proposed: ['accepted', 'declined', 'withdrawn'],
  accepted: ['fulfilled', 'withdrawn'],
  fulfilled: ['accepted'],
  declined: ['proposed'],
  withdrawn: ['proposed'],
}
export function canChangeRequest(from: RequestStatus, to: RequestStatus) {
  return next[from].includes(to)
}

export const requestFields = {
  description: z.string().trim().min(1).max(1000),
  expectedResponse: z.string().trim().min(1).max(1000).optional(),
}
export const request = z.object({
  id,
  version: id,
  eventRef,
  requestedBy: z.string().min(1),
  ...requestFields,
  workId: id.nullable(),
  status: requestStatus,
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
})
export type Request = z.infer<typeof request>

// The sender and event identity come from the stored receipt. Changing the
// assignment never changes who asked or what has already been fulfilled.
const commandId = z.uuid()
const target = { commandId, id, version: id }
export const requestCommand = z.discriminatedUnion('action', [
  z.strictObject({
    commandId,
    action: z.literal('create'),
    origin: eventRef.optional(),
    ...requestFields,
  }),
  z.strictObject({ ...target, action: z.literal('edit'), ...requestFields }),
  z.strictObject({ ...target, action: z.literal('transition'), status: requestStatus }),
  z.strictObject({ ...target, action: z.literal('assign'), workId: id.nullable() }),
])
export type RequestCommand = z.infer<typeof requestCommand>
