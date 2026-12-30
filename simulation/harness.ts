import { strict as assert } from 'node:assert'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock } from 'node:test'
import { setTimeout as deadline, clearTimeout as cancelDeadline } from 'node:timers'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { withDeadlines } from '@piteser/core/deadlines'

type RecordStep = (name: string, observation?: unknown) => void
type Trace = Array<{ at: number; name: string; observation?: unknown }>

export type Simulation = {
  seed: number
  now: () => number
  advance: (ms: number) => Promise<void>
  step: RecordStep
  directory: string
  choose: <T>(options: readonly T[]) => T
}
export function scenario(
  name: string,
  run: (sim: Simulation) => Promise<void>,
  clock: 'node' | 'browser' = 'node',
) {
  return { name, run, clock }
}
export type Scenario = ReturnType<typeof scenario>

function virtualDeadline(milliseconds: number) {
  const controller = new AbortController()
  setTimeout(() => {
    controller.abort(new DOMException('The operation timed out.', 'TimeoutError'))
  }, milliseconds)
  return controller.signal
}

// Replays use real SQLite commits, a virtual clock and scripted source traffic.
export function replay(script: Scenario, seed: number) {
  // Browser replays only mock Date in Node. Keep native unref'ed deadlines
  // there so a completed tool call cannot hold the process open for 90s.
  if (script.clock === 'browser') return runScenario(script, seed)
  return withDeadlines(virtualDeadline, () => runScenario(script, seed))
}

async function runScenario(script: Scenario, seed: number) {
  const trace: Trace = []
  const root = await mkdtemp(join(tmpdir(), 'piteser-simulation-'))
  const originalFetch = globalThis.fetch
  const epoch = Date.parse('2026-12-28T02:00:00Z')
  const record: RecordStep = (name, observation) => {
    if (process.env.PITESER_SIM_VERBOSE === '1')
      console.log(Date.now() - epoch, name, observation ?? '')
    trace.push({
      at: Date.now() - epoch,
      name,
      ...(observation === undefined ? {} : { observation: structuredClone(observation) }),
    })
  }
  let random = seed >>> 0
  let forbidden = 0
  // This clock deliberately remains real. A stalled scenario must fail even
  // if the virtual clock is waiting for a receipt that can never arrive.
  const timeout = Promise.withResolvers<never>()
  const watchdog = deadline(
    () =>
      timeout.reject(new Error(script.name + ' stalled at ' + (trace.at(-1)?.name ?? 'startup'))),
    30_000,
  )
  // Playwright drives page timers with page.clock. Its own Node transport
  // needs real timers while the journal and page share a virtual date.
  mock.timers.enable({
    apis: script.clock === 'browser' ? ['Date'] : ['Date', 'setTimeout', 'setInterval'],
    now: epoch,
  })
  globalThis.fetch = () => {
    forbidden++
    throw new Error('Simulations cannot contact external services')
  }
  try {
    await Promise.race([
      timeout.promise,
      script.run({
        seed,
        step: record,
        now: () => Date.now(),
        choose<T>(options: readonly T[]) {
          assert.ok(options.length)
          random = (Math.imul(1664525, random) + 1013904223) >>> 0
          return options[Math.floor((random * options.length) / 4294967296)]!
        },
        async advance(ms) {
          assert.ok(Number.isSafeInteger(ms) && ms >= 0)
          mock.timers.tick(ms)
          await nextTurn()
          record('advance', ms)
        },
        directory: root,
      }),
    ])
  } finally {
    cancelDeadline(watchdog)
    globalThis.fetch = originalFetch
    mock.timers.reset()
    await rm(root, { recursive: true, force: true })
  }
  assert.equal(forbidden, 0, 'The application attempted an unscripted external request')
  assert.ok(trace.length, 'A scenario must have observations')
  return trace
}
