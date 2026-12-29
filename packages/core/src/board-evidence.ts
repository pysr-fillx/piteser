import { z } from 'zod'

const count = z.int().nonnegative()
const percent = z
  .string()
  .regex(/^\d{1,3}(?:\.\d{1,6})?$/)
  .refine((value) => Number(value) <= 100)
export const cupFacts = z.object({
  approvedAt: z.iso.datetime(),
  commissionSharePercent: percent.refine((value) => Number(value) > 0),
  laterProposal: z.boolean(),
  settlements: count,
  matching: count,
  creditRecorded: z.boolean(),
  pendingCupWork: z.boolean(),
  deliveredCupClaim: z.boolean(),
})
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
  github: z
    .strictObject({
      status: z.enum(['ok', 'unavailable', 'no_match', 'unsupported']),
      checkedAt: z.iso.datetime(),
      numbers: z.array(z.int().positive()).max(5),
      searchUnavailable: z.boolean().optional(),
      policyUnavailable: z.boolean().optional(),
      example: z
        .strictObject({
          commissionSharePercent: percent,
          totalSavingsPercent: percent,
        })
        .optional(),
    })
    .optional(),
  cup: z
    .strictObject({
      status: z.enum(['ok', 'unavailable', 'inconsistent']),
      verified: cupFacts.optional(),
      stage: z.enum(['identity', 'target', 'session', 'receipt']).optional(),
      checkedAt: z.iso.datetime(),
    })
    .optional(),
  cloud: z.union([
    z.enum(['skipped', 'unavailable']),
    z.object({
      region: z.string().max(64),
      metricAlarms: z.object({ OK: count, ALARM: count, INSUFFICIENT_DATA: count }),
    }),
  ]),
})
export type ProjectCheck = z.infer<typeof projectCheck>
