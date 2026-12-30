import {
  measured,
  sampleLimit,
  type Health,
  type MeasuredEndpoint,
} from '@piteser/core/operations/health'
import type { Notice } from '@piteser/agent'
import type { CheckRecord } from '@piteser/agent/operations/tools'

type Sample = { at: number; code: number; ms: number }

// Bounded process-local HTTP measurements. Historical work evidence lives
// in the durable event journal. Never log requests, identifiers or errors.
export function operationsMetrics(write?: (line: string) => void) {
  const since = Date.now()
  const recent = new Map<MeasuredEndpoint, Sample[]>()
  function emit(entry: Record<string, string | number>) {
    if (!write) return
    try {
      write(JSON.stringify({ service: 'piteser', ...entry }))
    } catch {
      // Telemetry cannot affect a domain commit or response.
    }
  }
  return {
    check(this: void, { tool, method, outcome, at, durationMs }: CheckRecord) {
      emit({ event: 'tool.checked', tool, method, outcome, at, ms: durationMs })
    },
    event(this: void, { type, revision }: Notice) {
      emit({ event: type, revision, at: Date.now() })
    },
    scheduleUnavailable(this: void) {
      emit({ event: 'schedule.unavailable', at: Date.now() })
    },
    record(domain: MeasuredEndpoint, code: number, elapsed: number) {
      const point = { at: Date.now(), code, ms: Math.max(0, Math.round(elapsed)) }
      const samples = recent.get(domain) ?? []
      samples.push(point)
      if (samples.length > sampleLimit) samples.shift()
      recent.set(domain, samples)
      emit({ event: 'operations.request', domain, ...point })
    },
    snapshot(): Health {
      return {
        since,
        routes: measured.map((domain) => {
          const samples = recent.get(domain) ?? []
          const last = samples.at(-1)
          const durations = samples.map((sample) => sample.ms).sort((a, b) => a - b)
          return {
            domain,
            count: samples.length,
            invalid: samples.filter(({ code }) => code >= 400 && code < 500).length,
            errors: samples.filter(({ code }) => code >= 500).length,
            ...(last
              ? {
                  lastAt: last.at,
                  lastCode: last.code,
                  p95: durations[Math.ceil(durations.length * 0.95) - 1]!,
                }
              : {}),
          }
        }),
      }
    },
  }
}
