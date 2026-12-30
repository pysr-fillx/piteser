import { z } from 'zod'
import {
  checkMethod,
  checkOutcome,
  type CheckId,
  type CheckOutcome,
  type Tool,
  type ToolObservation,
} from '@piteser/core/operations/tools'
import { accountRequests } from '../../connectors.ts'
import type { Agent } from '../../index.ts'

type Check = NonNullable<Tool['check']>
type Probe = {
  method: Check['method']
  run: (signal: AbortSignal) => Promise<CheckOutcome>
}
export type ToolProbes = Partial<Record<CheckId, Probe>>
export type CheckRecord = ToolObservation & { tool: CheckId; method: Check['method'] }

export function checkFailure(status: number): CheckOutcome {
  if (status === 401) return 'unauthorized'
  if (status === 403) return 'forbidden'
  if (status === 429) return 'rate-limited'
  return 'failed'
}

export function lookupProbes(env: NodeJS.ProcessEnv, transport: typeof fetch): ToolProbes {
  const { publicGitHub, github, notion, gmail } = accountRequests(env, transport)
  function identity(
    method: Check['method'],
    fetchIdentity: (signal: AbortSignal) => Promise<Response>,
    schema: z.ZodType,
  ): Probe {
    return {
      method,
      async run(signal) {
        const response = await fetchIdentity(signal)
        if (!response.ok) {
          if (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')
            return 'rate-limited'
          return checkFailure(response.status)
        }
        if (!schema.safeParse(await response.json()).success) return 'failed'
        return method === 'github-public' ? 'reachable' : 'verified'
      },
    }
  }
  const probes: ToolProbes = {
    github: publicGitHub
      ? identity(
          'github-public',
          github,
          z.object({
            resources: z.object({ search: z.object({ limit: z.int().nonnegative() }) }),
          }),
        )
      : identity(
          'github-identity',
          github,
          z.object({ id: z.int().positive(), login: z.string().min(1) }),
        ),
  }
  if (notion)
    probes.notion = identity(
      'notion-identity',
      notion,
      z.object({
        object: z.literal('user'),
        type: z.literal('bot'),
        id: z.string().min(1),
      }),
    )
  if (gmail)
    probes.gmail = identity('gmail-profile', gmail, z.object({ emailAddress: z.string().min(1) }))
  return probes
}

// Keep a short, credential-free history only for the active client. Restarting
// the service or changing adapters drops the evidence rather than inheriting
// an old token's success. Concurrent paired devices share a single attempt.
const cooldown = 15_000
const lifetime = 5 * 60_000
const timeout = 8_000
type Recordings = { recent: ToolObservation[]; pending?: Promise<void> }
const byHost = new WeakMap<Agent, WeakMap<Probe, Recordings>>()

function history(agent: Agent, probe: Probe): Recordings {
  let host = byHost.get(agent)
  if (!host) {
    host = new WeakMap()
    byHost.set(agent, host)
  }
  let record = host.get(probe)
  if (!record) {
    record = { recent: [] }
    host.set(probe, record)
  }
  return record
}

async function measure(agent: Agent, probe: Probe): Promise<ToolObservation> {
  const started = Date.now()
  const deadline = new AbortController()
  const signal = AbortSignal.any([agent.shutdown.signal, deadline.signal])
  const timer = setTimeout(() => deadline.abort(), timeout)
  let outcome: CheckOutcome
  try {
    signal.throwIfAborted()
    const expired = new Promise<'timeout'>((resolve) => {
      signal.addEventListener('abort', () => resolve('timeout'), { once: true })
    })
    const result = await Promise.race([probe.run(signal), expired])
    outcome = checkOutcome.parse(result)
  } catch {
    // SDK exceptions can contain URLs, bot tokens and private response bodies.
    outcome = deadline.signal.aborted ? 'timeout' : 'failed'
  } finally {
    clearTimeout(timer)
    deadline.abort()
  }
  const at = Date.now()
  return { at, durationMs: Math.max(0, at - started), outcome }
}

export async function checkNow(
  agent: Agent,
  id: CheckId,
  probe: Probe,
  observe?: (record: CheckRecord) => void,
) {
  const record = history(agent, probe)
  if (record.pending) return record.pending
  if (record.recent[0] && Date.now() < record.recent[0].at + cooldown) return
  record.pending = measure(agent, probe)
    .then((observation) => {
      record.recent = [observation, ...record.recent.slice(0, 5)]
      try {
        observe?.({ tool: id, method: checkMethod.parse(probe.method), ...observation })
      } catch {
        // An unavailable telemetry sink must never retry or fail a completed check.
      }
    })
    .finally(() => {
      delete record.pending
    })
  return record.pending
}

export function latestChecks(agent: Agent, id: CheckId, probe: Probe): Check {
  const { recent } = history(agent, probe)
  const latest = recent[0]
  return {
    id,
    method: probe.method,
    recent,
    ...(latest ? { expiresAt: latest.at + lifetime, retryAt: latest.at + cooldown } : {}),
  }
}
