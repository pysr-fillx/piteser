import { z } from 'zod'
import { id } from '../contracts.ts'
import { slackIntent } from '../mentions.ts'
import { timelineRun } from '../timeline.ts'

// A verdict is the model's answer. A fallback is a local decision. Never
// include the provider's output, exception or the text that was screened.
export const routingResult = z.union([
  z.strictObject({ intent: slackIntent }),
  z.strictObject({ fallback: z.enum(['invalid-output', 'provider-error', 'timeout']) }),
  z.strictObject({ interrupted: z.enum(['shutdown', 'restart']) }),
  z.strictObject({ pending: z.literal(true) }),
])
export type RoutingResult = z.infer<typeof routingResult>
export const classificationCall = timelineRun.shape.calls.element
  .extend({ botId: z.literal('piteser'), routing: routingResult })
  .strict()
export type ClassificationCall = z.infer<typeof classificationCall>

// Each admitted message can be classified once. The native receipt is the
// lookup key, while runId identifies the actual invocation of the adapter.
export const slackClassification = z.strictObject({ id, runId: id, call: classificationCall })

const failures = {
  'invalid-output': 'Invalid output',
  'provider-error': 'Provider error',
  timeout: 'Timed out',
}
const verdicts = {
  capabilities: 'a capabilities check',
  connection: 'a connection check',
  readiness: 'a readiness check',
  investigate: 'private research',
  implement: 'private planning',
  review: 'owner review',
  ignore: 'no action',
}
export function routingLabel(result: RoutingResult) {
  if ('intent' in result) return 'Model chose ' + verdicts[result.intent]
  if ('fallback' in result) return failures[result.fallback] + ' · Fell back to review'
  if ('interrupted' in result)
    return result.interrupted === 'shutdown' ? 'Cancelled on shutdown' : 'Interrupted by restart'
  return 'Awaiting verdict'
}
