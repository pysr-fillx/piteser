import { z } from 'zod'

const count = z.int().nonnegative()
// Collected by the host before the provider sees the request. This summary
// deliberately omits search terms, source contents and operational identities.
export const projectCheck = z.strictObject({
  checked: count,
  observations: count,
  snapshots: z
    .array(
      z.object({
        repo: z.string().max(160),
        sha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
        reviewed: z.literal(true).optional(),
        sample: z.object({ candidates: count, inspected: count }).optional(),
        matches: count,
      }),
    )
    .max(16),
  unavailable: count,
  cloud: z.union([
    z.enum(['skipped', 'unavailable']),
    z.object({
      region: z.string().max(64),
      metricAlarms: z.object({ OK: count, ALARM: count, INSUFFICIENT_DATA: count }),
    }),
  ]),
})
export type ProjectCheck = z.infer<typeof projectCheck>
