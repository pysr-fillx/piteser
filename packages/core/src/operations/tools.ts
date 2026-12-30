import { z } from 'zod'
import { id } from '../contracts.ts'
import { routingResult } from './classification.ts'
import { workRef } from './work.ts'

// The browser can choose one installed check. It cannot supply an endpoint,
// credential, operation, agent, project, message or command.
export const checkId = z.enum(['github', 'notion', 'gmail', 'slack', 'telegram', 'codeo'])
export type CheckId = z.infer<typeof checkId>
export const toolsQuery = z.strictObject({ check: checkId.optional() })

export const checkMethod = z.enum([
  'github-identity',
  'github-public',
  'notion-identity',
  'gmail-profile',
  'slack-installation',
  'telegram-identity',
  'codeo-catalog',
])
export const checkOutcome = z.enum([
  'verified',
  'reachable',
  'partial',
  'unauthorized',
  'forbidden',
  'rate-limited',
  'failed',
  'timeout',
])
export type CheckOutcome = z.infer<typeof checkOutcome>
const count = z.int().nonnegative()
const observation = z.strictObject({
  at: count,
  durationMs: count,
  outcome: checkOutcome,
})
export type ToolObservation = z.infer<typeof observation>
const availability = z.strictObject({
  id: checkId,
  method: checkMethod,
  // Newest first. Evidence belongs to this server's loaded configuration.
  recent: z.array(observation).max(6),
  expiresAt: count.optional(),
  retryAt: count.optional(),
})
const activityPoint = z.strictObject({
  at: count,
  work: workRef.optional(),
  routing: routingResult.optional(),
})
const activity = z.strictObject({
  sample: z.enum(['model', 'search', 'slack', 'telegram', 'discussion', 'task']),
  completed: count,
  failed: count,
  uncertain: count,
  latestCompletion: activityPoint.optional(),
  latestFailure: activityPoint.optional(),
  latestUncertain: activityPoint.optional(),
})
export type ToolActivity = z.infer<typeof activity>
const tool = z.strictObject({
  id,
  label: z.string(),
  detail: z.string(),
  mode: z.string(),
  category: z.enum(['channel', 'search', 'provider', 'project', 'workspace']),
  available: z.boolean(),
  agents: z.array(z.strictObject({ id, name: z.string() })),
  check: availability.optional(),
  activity: activity.optional(),
})
export type Tool = z.infer<typeof tool>
export const toolsResult = z.strictObject({
  observedAt: count,
  tools: z.array(tool),
})
export type ToolsResult = z.infer<typeof toolsResult>

// Display freshness uses the server clock. A working runtime or a previous
// successful call is not evidence that a particular credential is valid now.
export function toolStatus(tool: Tool, now: number) {
  if (!tool.available) return 'disabled'
  if (!tool.check) return 'configured'
  const latest = tool.check.recent[0]
  if (!latest) return 'unchecked'
  if (tool.check.expiresAt != null && tool.check.expiresAt <= now) return 'stale'
  return latest.outcome
}
