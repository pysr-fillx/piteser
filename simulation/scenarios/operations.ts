import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { domains, domainPath } from '@piteser/core/operations'
import { healthResult, sampleLimit } from '@piteser/core/operations/health'
import { workResult } from '@piteser/core/operations/work'
import { scenario } from '../harness.ts'

export default scenario('operations', async (sim) => {
  const logs: string[] = []
  let offline = false
  let brokenSink = false
  const entered = Promise.withResolvers<void>()
  const scheduler = Promise.withResolvers<'verified'>()
  let probes = 0
  const app = await sim.boot({
    logOperations(line) {
      if (brokenSink) throw new Error('Telemetry sink unavailable')
      logs.push(line)
    },
    channels: { slack: false, telegram: true },
    toolProbes: {
      telegram: {
        method: 'telegram-identity',
        async run() {
          probes++
          entered.resolve()
          return scheduler.promise
        },
      },
    },
    models: {
      providers() {
        if (offline) throw new Error('private-provider-diagnostic')
        return [
          { id: 'cod', label: 'Local', available: true, models: ['test'], defaultModel: 'test' },
        ]
      },
      async *generate() {
        yield 'private-model-output'
      },
    },
  })
  const health = () => app.read('health', healthResult)
  const initial = await health()
  assert.equal(initial.since, sim.now())
  assert.deepEqual(
    initial.routes.map((route) => route.domain),
    [...domains],
  )
  assert.ok(initial.routes.every((row) => row.count === 0 && row.p95 === undefined))
  const assetRequest = (path: string) =>
    fetch(app.origin + path, { headers: { connection: 'close' } })
  const directory = app.directory
  await mkdir(join(directory, 'assets'), { recursive: true })
  await writeFile(join(directory, 'assets', 'app-12.js'), 'void 0')
  const shell = await (await assetRequest('/')).text()
  assert.match(shell, /Simulation/)
  for (const domain of domains) {
    const page = await assetRequest(domainPath(domain) + '?id=unknown')
    assert.equal(page.status, 200)
    assert.equal(page.headers.get('cache-control'), 'no-store')
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
    assert.match(page.headers.get('content-security-policy')!, /frame-ancestors 'none'/)
    assert.equal(await page.text(), shell)
  }
  for (const path of [
    '/console',
    '/console/?view=timeline',
    '/console?view=board',
    '/console/work/',
    '/console/intake?id=x',
  ]) {
    const root = await assetRequest(path)
    assert.equal(root.status, 200)
    assert.equal(root.redirected, false)
    assert.equal(await root.text(), shell)
  }
  const asset = await assetRequest('/assets/app-12.js')
  assert.equal(await asset.text(), 'void 0')
  assert.match(asset.headers.get('cache-control')!, /immutable/)
  for (const path of [
    '/console/unknown/',
    '/console/index.html',
    '/assets/missing.js',
    '/console/assets/missing.js',
    '/console/assets/app-12.js',
    '/console/tools/index.html',
    '/console/work/extra',
    '/consoleextra',
    '/console/assets/foreign/file.js',
    '/console/assets/private.json',
  ]) {
    const response = await assetRequest(path)
    assert.equal(response.status, 404)
    await response.text()
  }
  for (const [headers, status] of [
    [{ origin: app.origin }, 401],
    [{ origin: 'https://elsewhere.invalid', cookie: app.cookie }, 403],
    [{ cookie: app.cookie }, 403],
    [{ origin: app.origin, cookie: app.cookie, 'sec-fetch-site': 'cross-site' }, 403],
  ] as const) {
    const response = await fetch(app.origin + '/api/operations/tools', {
      method: 'POST',
      headers: { connection: 'close', ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ check: 'telegram' }),
    })
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    await response.text()
  }
  assert.equal(probes, 0)
  await app.post('missing', {}, 404)
  await app.post('health', { code: 'private-field' }, 400)
  assert.deepEqual(await health(), initial)
  sim.step('Public assets contain no workspace. Only paired same-origin requests enter a domain.')

  const title = 'private-incident-1234'
  await app.send('/api/commands', {
    requestId: 'private-command',
    command: { type: 'task.create', title, botId: 'reviewer' },
  })
  assert.equal((await app.read('work', workResult, { search: title })).items[0]?.title, title)
  await app.post('work', { search: 'private-search', unauthorized: true }, 400)
  await app.post('tools', { check: 'slack' }, 409)
  offline = true
  const failure = await app.post('tools', {}, 500)
  assert.deepEqual(failure, { error: 'Unable to read this dashboard.' })
  offline = false
  const rows = (await health()).routes
  const work = rows.find((route) => route.domain === 'work')!
  const tools = rows.find((route) => route.domain === 'tools')!
  assert.equal(work.count, 2)
  assert.equal(work.invalid, 1)
  assert.equal(work.lastCode, 400)
  assert.equal(tools.count, 2)
  assert.equal(tools.invalid, 1)
  assert.equal(tools.errors, 1)
  assert.equal(tools.lastCode, 500)
  assert.ok(Number.isInteger(tools.p95))
  assert.equal(probes, 0)

  const other = await app.pair()
  const verifying = other.post('tools', { check: 'telegram' }, 401)
  await entered.promise
  const ended = await fetch(app.origin + '/api/session', {
    method: 'DELETE',
    headers: { connection: 'close', origin: app.origin, cookie: other.cookie },
  })
  assert.equal(ended.status, 200)
  assert.deepEqual(await ended.json(), { paired: false })
  await sim.advance(sim.choose([12, 240, 1800]))
  scheduler.resolve('verified')
  await verifying
  const revoked = (await health()).routes.find((route) => route.domain === 'tools')!
  assert.equal(revoked.lastCode, 401)
  assert.equal(revoked.invalid, tools.invalid + 1)
  await other.post('work', {}, 401)
  await app.post('tools', { check: 'telegram' })
  assert.equal(probes, 1)
  assert.ok(logs.some((line) => line.includes('"event":"tool.checked"')))
  assert.ok(logs.some((line) => line.includes('"revision":')))
  assert.ok(logs.some((line) => line.includes('"event":"operations.request"')))
  for (const line of logs) {
    assert.doesNotMatch(line, /private-|error":|cookie|https?:|headers|body|secret/)
    const event = JSON.parse(line)
    assert.equal(event.service, 'piteser')
    const allowed = [
      'at',
      'code',
      'domain',
      'event',
      'method',
      'ms',
      'outcome',
      'revision',
      'service',
      'tool',
    ]
    assert.ok(Object.keys(event).every((key) => allowed.includes(key)))
  }
  sim.step(
    'Revocation during a credential check discards the response. A second device reuses its receipt.',
    { probes, errors: tools.errors, invalid: tools.invalid },
  )

  brokenSink = true
  for (let index = 0; index < sampleLimit; index++) await app.post('work', {})
  const bounded = (await health()).routes.find((route) => route.domain === 'work')!
  assert.equal(bounded.count, sampleLimit)
  assert.equal(bounded.invalid, 0)
  assert.equal(bounded.lastCode, 200)
  await app.restart()
  assert.ok((await health()).routes.every((route) => !route.count))
  const saved = await app.read('work', workResult)
  assert.equal(saved.items[0]?.title, title)
  sim.step('Metrics roll over and reset independently. The journal survives a restart.', {
    samples: bounded.count,
    total: saved.total,
  })
})
