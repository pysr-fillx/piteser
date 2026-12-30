import assert from 'node:assert/strict'
import { messagesApi } from '../../apps/web/server/app.ts'
import { Pairing, pairingSettings, sessionSeconds } from '../../apps/web/server/pairing.ts'
import { scenario } from '../harness.ts'

export default scenario('pairing', async (sim) => {
  const origin = 'https://workspace.example'
  const settings = pairingSettings(sim.directory, { PITESER_PUBLIC_ORIGIN: origin })
  for (const invalid of ['', 'http://workspace.example', origin + '/other']) {
    assert.throws(() => pairingSettings(sim.directory, { PITESER_PUBLIC_ORIGIN: invalid }))
  }
  let devices = new Pairing(settings)
  let launches = 0
  const app = () =>
    messagesApi(
      sim.directory,
      null,
      undefined,
      async () => {
        launches++
        return { stdout: '{}' }
      },
      devices,
    )
  let server = app()
  const headers = {
    'x-piteser': 'messages',
    'x-forwarded-proto': 'https',
    'content-type': 'application/json',
    origin,
  }
  const request = async (path: string, method = 'GET', cookie = '', body?: object) => {
    const response = await server.request('http://workspace.example/api/' + path, {
      method,
      headers: { ...headers, cookie },
      ...(body && { body: JSON.stringify(body) }),
    })
    sim.step(method + ' ' + path, response.status)
    return response
  }
  const pair = (code: string) => request('session', 'POST', '', { code })
  const entry = {
    id: 'ec4cf14b-8ef4-4c6b-85ee-ee805c3a9b42',
    source: 'manual',
    text: 'Saved in the private journal',
  }
  try {
    assert.equal((await server.request('http://127.0.0.1/api/all', { headers })).status, 403)
    assert.equal(
      (
        await server.request(origin + '/api/all', {
          headers: { ...headers, 'x-forwarded-proto': 'http' },
        })
      ).status,
      403,
    )
    for (const path of [
      'all',
      'slack',
      'timer',
      'telegram',
      'github',
      'aws',
      'manual',
      'providers',
    ]) {
      assert.equal((await request(path)).status, 401)
    }
    assert.equal(launches, 0)
    assert.equal((await request('events', 'POST', '', entry)).status, 401)
    assert.deepEqual(await (await request('session')).json(), { required: true, paired: false })
    const expired = devices.issue()
    await sim.advance(5 * 60_000)
    assert.equal((await pair(expired)).status, 401)
    const code = devices.issue()
    const login = await pair(code)
    assert.equal(login.status, 200)
    assert.equal((await pair(code)).status, 401)
    const cookie = login.headers.get('set-cookie')!
    assert.match(
      cookie,
      /^__Host-piteser=.+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=2592000; Secure$/,
    )
    const header = cookie.split(';')[0]!
    assert.equal((await request('events', 'POST', header, entry)).status, 204)
    devices.close()
    devices = new Pairing(settings)
    server = app()
    assert.equal((await request('all', 'GET', header)).status, 200)
    assert.equal((await request('session', 'DELETE', header)).status, 200)
    assert.equal((await request('all', 'GET', header)).status, 401)
    const another = (await pair(devices.issue())).headers.get('set-cookie')!.split(';')[0]!
    await sim.advance(sessionSeconds * 1000)
    assert.equal((await request('all', 'GET', another)).status, 401)
  } finally {
    devices.close()
  }
})
