import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { messagesApi } from '../../apps/web/server/app.ts'
import { providerSnapshot } from '../../apps/web/contract.ts'
import type { StatusCommand } from '../../apps/web/server/providers.ts'
import { scenario } from '../harness.ts'

export default scenario('providers', async (sim) => {
  const origin = 'http://127.0.0.1:4173'
  const url = origin + '/api/providers'
  const headers = { 'x-piteser': 'messages' }
  const secret = 'private-launcher-output'
  const commands: string[] = []
  const started = Promise.withResolvers<void>()
  const signedIn = Promise.withResolvers<void>()
  let phase = 'install'
  const run: StatusCommand = async (command, args) => {
    commands.push([command, ...args].join(' '))
    const codex = command === 'codex'
    if (phase === 'install') throw Object.assign(new Error(secret), { code: codex ? 'ENOENT' : 1 })
    if (phase === 'login') {
      if (codex) throw Object.assign(new Error(secret), { code: 1 })
      return { stdout: JSON.stringify({ loggedIn: false, email: secret }) }
    }
    if (phase === 'failure') {
      if (codex) throw Object.assign(new Error(secret), { killed: true })
      return { stdout: secret }
    }
    if (phase === 'partial' && !codex) throw Object.assign(new Error(secret), { code: 'ENOENT' })
    if (phase === 'refresh') {
      started.resolve()
      await signedIn.promise
    }
    return { stdout: codex ? secret : JSON.stringify({ loggedIn: true, email: secret }) }
  }
  const app = messagesApi(sim.directory, null, undefined, run)
  const demo = messagesApi(sim.directory, {}, undefined, run)
  async function read(api = app) {
    const result = await api.request(url, { headers })
    assert.equal(result.status, 200)
    assert.equal(result.headers.get('cache-control'), 'no-store')
    const body = await result.text()
    assert(!body.includes(secret))
    const data = providerSnapshot.parse(JSON.parse(body))
    assert.equal(data.sample, api === demo)
    assert.equal(data.checkedAt, sim.now())
    sim.step('provider status', data)
    return [data.codex, data.eopay]
  }

  assert.equal((await app.request(url)).status, 403)
  assert.equal(
    (await app.request(url, { headers: { ...headers, origin: 'https://example.org' } })).status,
    403,
  )
  assert.equal(
    (await app.request(url, { method: 'POST', headers: { ...headers, origin } })).status,
    404,
  )
  assert.deepEqual(await read(demo), ['available', 'available'])
  assert.equal(commands.length, 0)
  assert.deepEqual(await read(), ['missing', 'setup'])
  phase = 'login'
  assert.deepEqual(await read(), ['setup', 'setup'])
  phase = 'refresh'
  const initial = read()
  await started.promise
  const secondTab = read()
  await sim.advance(sim.choose([20, 80, 150]))
  signedIn.resolve()
  assert.deepEqual(await initial, ['available', 'available'])
  assert.deepEqual(await secondTab, ['available', 'available'])
  phase = 'failure'
  assert.deepEqual(await read(), ['timeout', 'unknown'])
  phase = 'partial'
  assert.deepEqual(await read(), ['available', 'missing'])
  phase = 'recovered'
  assert.deepEqual(await read(), ['available', 'available'])
  assert.deepEqual(
    commands,
    Array(6).fill(['codex login status', 'claudeo auth status --json']).flat(),
  )
  assert.deepEqual(readdirSync(sim.directory), [])
})
