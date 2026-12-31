import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { ToolAudit } from '@piteser/core/audit'
import { createAuthorizer } from '@piteser/core/authorization'
import { createExecutor } from '@piteser/core/executor'
import { loadPlatform, ownerRun, type Platform } from '../../bot/src/platform.ts'
import { investigate } from '../../bot/src/investigate.ts'
import { AutomationQueue } from '../../bot/src/automation/queue.ts'
import { RetryApprovalError, RetryApprovals } from '../../bot/src/approvals.ts'
import { retryFailed } from '../../bot/src/tools/retry.ts'
import { exampleCommand, examplePlatform } from './example.ts'
import { agents, sampleAgent } from '../agents.ts'

function approvals(platform: Platform, sample: boolean) {
  if (!platform.retry) return
  return new RetryApprovals(platform.directory, {
    context: ownerRun(),
    resource: platform.retry.resource,
    authorize: createAuthorizer(platform.policy),
    execute: (target, signal) => retryFailed(target, signal, sample ? exampleCommand : undefined),
  })
}
function recent<T>(store: { recent: () => T; close: () => void }) {
  try {
    return store.recent()
  } finally {
    store.close()
  }
}

function snapshot(platform: Platform, sample: boolean) {
  const {
    directory,
    settings: { github, aws },
    tools,
    policy,
    retry,
  } = platform
  const rules = []
  if (github)
    rules.push({ source: 'github' as const, target: github.repository, enabled: github.automate })
  if (aws?.alarmName)
    rules.push({ source: 'aws' as const, target: aws.alarmName, enabled: aws.automate })
  const reviews = approvals(platform, sample)
  const pending = reviews ? recent(reviews) : []
  return {
    sample,
    model: !!platform.model,
    modelName: !sample && platform.model ? (process.env.PITESER_AGENT_MODEL ?? null) : null,
    policy,
    rules,
    definitions: [...tools.map((tool) => tool.definition), ...(retry ? [retry] : [])],
    approvals: pending,
    calls: recent(new ToolAudit(directory)),
    events: recent(new AutomationQueue(directory)),
  }
}
export type Overview = ReturnType<typeof snapshot>

const input = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('ask'), prompt: z.string().trim().min(1).max(4000) }),
  z.strictObject({ action: z.literal('example'), profile: sampleAgent }),
  z.strictObject({
    action: z.literal('read'),
    name: z.string().regex(/^[a-z_]{1,64}$/),
    input: z.record(z.string(), z.unknown()),
  }),
  z.strictObject({
    action: z.literal('propose'),
    repo: z.string().max(150),
    runId: z.int().positive(),
    attempt: z.int().positive(),
  }),
  z.strictObject({
    action: z.literal('decide'),
    id: z.uuid(),
    decision: z.enum(['approve', 'reject']),
  }),
])
export type Operation = z.infer<typeof input>

async function perform(
  platform: Platform,
  sample: boolean,
  request: Operation,
  signal: AbortSignal,
) {
  const context = ownerRun()
  if (request.action === 'ask' || request.action === 'example') {
    if (!platform.model) throw new Error('No model available')
    const example = request.action === 'example' ? request.profile : undefined
    const result = await investigate(
      { ...platform, model: platform.model },
      example ? { ...context, agentId: example } : context,
      request.action === 'example' ? agents[request.profile].question : request.prompt,
      signal,
    )
    return { ...result, runId: context.runId }
  }
  if (request.action === 'read') {
    const audit = new ToolAudit(platform.directory)
    try {
      const executor = createExecutor(platform.tools, createAuthorizer(platform.policy), audit)
      return await executor
        .forRun(context)
        .invoke({ name: request.name, input: request.input }, signal)
    } finally {
      audit.close()
    }
  }
  const reviews = approvals(platform, sample)
  if (!reviews) throw new RetryApprovalError('denied')
  try {
    if (request.action === 'propose') {
      const { repo, runId, attempt } = request
      return reviews.propose({ repo, runId, attempt })
    }
    return await reviews.decide(request.id, request.decision, signal)
  } finally {
    reviews.close()
  }
}
export type OperationResult = Awaited<ReturnType<typeof perform>>

// Mounted after the session, origin and pairing checks. A normal unpaired
// development server can never operate the host's signed-in CLIs.
export function addOperations(app: Hono, directory: string, sample: boolean, paired: boolean) {
  const enabled = () => sample || (paired && process.env.PITESER_TOOLS === 'on')
  const open = () => (sample ? examplePlatform(directory) : loadPlatform(directory))
  app.get('/api/operations', (c) => {
    if (!enabled()) return c.json({ disabled: true })
    try {
      return c.json(snapshot(open(), sample))
    } catch {
      return c.json({ error: 'Check the private tool configuration.' }, 503)
    }
  })
  let busy = false
  app.post('/api/operations', bodyLimit({ maxSize: 16384 }), async (c) => {
    if (!enabled()) return c.body(null, 403)
    if (c.req.header('content-type') !== 'application/json') return c.body(null, 415)
    const body = input.safeParse(await c.req.json().catch(() => null))
    if (!body.success || (!sample && body.data.action === 'example')) return c.body(null, 400)
    if (busy) return c.body(null, 409)
    busy = true
    try {
      return c.json(await perform(open(), sample, body.data, c.req.raw.signal))
    } catch (error) {
      if (error instanceof RetryApprovalError)
        return c.body(null, error.code === 'conflict' ? 409 : 403)
      return c.body(null, 503)
    } finally {
      busy = false
    }
  })
}
