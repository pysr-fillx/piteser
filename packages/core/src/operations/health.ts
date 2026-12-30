import { z } from 'zod'
import { domains } from './index.ts'

export const measured = domains
export type MeasuredEndpoint = (typeof measured)[number]
export const sampleLimit = 200
const nonnegative = z.int().nonnegative()
export const healthResult = z.strictObject({
  since: nonnegative,
  simulated: z.literal(true).optional(),
  routes: z.array(
    z.strictObject({
      domain: z.enum(measured),
      count: nonnegative,
      invalid: nonnegative,
      errors: nonnegative,
      lastAt: nonnegative.optional(),
      lastCode: nonnegative.optional(),
      p95: nonnegative.optional(),
    }),
  ),
})
export type Health = z.infer<typeof healthResult>
