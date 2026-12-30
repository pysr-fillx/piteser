import { strict as assert } from 'node:assert'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock } from 'node:test'
import { setTimeout as deadline, clearTimeout as cancelDeadline } from 'node:timers'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { Agent, Store, type Connectors, type Models } from '@piteser/agent'
import { withDeadlines } from '@piteser/core/deadlines'
import type { SlackMentionTransport, MessagingChannels } from '@piteser/core'
import type { z } from 'zod'
import { listen } from '../apps/bot/src/http/web.ts'
import type { OperationsOptions } from '../apps/bot/src/http/operations.ts'
import { Sessions } from '../apps/bot/src/http/sessions.ts'

type Boot = OperationsOptions & {
  models?: Models
  channels?: MessagingChannels
  services?: Connectors
  slack?: SlackMentionTransport
  autoBoard?: boolean
  decisions?: boolean
}

const defaultModels: Models = {
  providers: () => [
    { id: 'cod', label: 'Codex', available: true, models: ['test'], defaultModel: 'test' },
  ],
  async *generate() {
    yield 'Saved response'
  },
}
const offline: Connectors = { connections: [], lookup: () => assert.fail('Unexpected lookup') }

type RecordStep = (name: string, observation?: unknown) => void
type Trace = Array<{ at: number; name: string; observation?: unknown }>

function client(origin: string, cookie: string, record: RecordStep) {
  async function send(path: string, payload: unknown, status = 200) {
    const response = await fetch(origin + path, {
      method: 'POST',
      headers: { origin, cookie, connection: 'close', 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'error',
    })
    const data: unknown = await response.json()
    assert.equal(
      response.status,
      status,
      path + ' expected HTTP ' + status + ', received ' + response.status,
    )
    record('request', { path, status })
    return data
  }
  function post(domain: string, payload: unknown, expectedStatus = 200) {
    return send('/api/operations/' + domain, payload, expectedStatus)
  }
  return {
    cookie,
    send,
    post,
    async read<T>(domain: string, schema: z.ZodType<T>, input: object = {}): Promise<T> {
      return schema.parse(await post(domain, input))
    },
  }
}

export type SimulatedClient = ReturnType<typeof client>
export type SimulatedApp = SimulatedClient & {
  agent: Agent
  store: Store
  origin: string
  directory: string
  pair: () => Promise<SimulatedClient>
  restart: (changes?: Boot) => Promise<SimulatedApp>
  stop: () => Promise<void>
}

async function install(
  directory: string,
  config: Boot,
  record: RecordStep,
  allowed: Set<string>,
): Promise<SimulatedApp> {
  const store = new Store(directory)
  const detach = store.subscribe(({ type, revision }) => record('event', { type, revision }))
  const agent = new Agent(
    store,
    config.models ?? defaultModels,
    config.services ?? offline,
    config.channels ?? { slack: !!config.slack, telegram: false },
  )
  if (config.slack) agent.slackInbox.bind(config.slack, config.autoBoard, config.decisions)
  const server = await listen(agent, { ...config, directory, port: 0 })
  const { origin } = server
  allowed.add(origin)
  const sessions = new Sessions(store)
  const pair = async () => {
    const response = await fetch(origin + '/api/session', {
      method: 'POST',
      headers: { origin, connection: 'close', 'content-type': 'application/json' },
      body: JSON.stringify({ code: sessions.issue() }),
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { paired: true })
    const cookie = response.headers.get('set-cookie')?.split(';')[0]
    assert.ok(cookie)
    record('pair')
    return client(origin, cookie, record)
  }
  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    allowed.delete(origin)
    await server.stop()
    await agent.close()
    detach()
    record('stop')
  }
  try {
    const owner = await pair()
    return {
      ...owner,
      directory,
      origin,
      agent,
      store,
      pair,
      stop,
      async restart(changes = {}) {
        await stop()
        const restarted = await install(directory, { ...config, ...changes }, record, allowed)
        Object.assign(this, restarted)
        return this
      },
    }
  } catch (error) {
    await stop()
    throw error
  }
}

export type Simulation = {
  seed: number
  now: () => number
  advance: (ms: number) => Promise<void>
  step: RecordStep
  boot: (options?: Boot) => Promise<SimulatedApp>
  choose: <T>(options: readonly T[]) => T
}
export function scenario(name: string, run: (sim: Simulation) => Promise<void>) {
  return { name, run }
}
export type Scenario = ReturnType<typeof scenario>

function virtualDeadline(milliseconds: number) {
  const controller = new AbortController()
  setTimeout(() => {
    controller.abort(new DOMException('The operation timed out.', 'TimeoutError'))
  }, milliseconds)
  return controller.signal
}

// The clock controls the real scheduler, retry timers, expiries and cooldowns.
// Keys, cookies, ephemeral ports and UUIDs stay real and never enter a trace.
export function replay(script: Scenario, seed: number) {
  return withDeadlines(virtualDeadline, () => runScenario(script, seed))
}

async function runScenario(script: Scenario, seed: number) {
  const trace: Trace = []
  const apps: SimulatedApp[] = []
  const allowed = new Set<string>()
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
  mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: epoch })
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (!allowed.has(url.origin)) {
      forbidden++
      throw new Error('Only isolated local listeners may receive simulation traffic')
    }
    return originalFetch(input, { ...init, redirect: 'error' })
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
        async boot(options = {}) {
          const dir = await mkdtemp(join(root, 'app-'))
          await writeFile(join(dir, 'index.html'), '<main>Simulation</main>')
          const app = await install(dir, options, record, allowed)
          apps.push(app)
          return app
        },
      }),
    ])
  } finally {
    try {
      for (const app of apps.reverse()) await app.stop()
    } finally {
      cancelDeadline(watchdog)
      globalThis.fetch = originalFetch
      mock.timers.reset()
      await rm(root, { recursive: true, force: true })
    }
  }
  assert.equal(forbidden, 0, 'The application attempted an unscripted external request')
  assert.ok(trace.length, 'A scenario must have observations')
  return trace
}
