import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { scopes, xClient } from './client.ts'
import type { ReleaseProject } from '@piteser/core/releases'
import type { XStore } from './store.ts'

// Only the one-time setup command listens for OAuth. No public callback is
// exposed in the PWA, and the code never appears in a terminal or log.
export async function connectX(
  store: XStore,
  project: ReleaseProject,
  clientId: string,
  ready: (url: string) => void,
  transport: typeof fetch = fetch,
  port = 47207,
) {
  if (!/^[\w.-]{1,256}$/.test(clientId)) throw new Error('Invalid X client ID')
  const verifier = randomBytes(48).toString('base64url')
  const state = randomBytes(32).toString('base64url')
  const pending = Promise.withResolvers<string>()
  const server = createServer()
  const signal = AbortSignal.timeout(300000)
  const cancel = () => pending.reject(new Error('X authorization cancelled'))
  try {
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Cannot start X callback')
    const callback = new URL('http://127.0.0.1:' + address.port + '/x/callback')
    let consumed = false
    server.on('request', (req, res) => {
      res.setHeader('cache-control', 'no-store')
      res.setHeader('content-type', 'text/plain; charset=utf-8')
      res.setHeader('referrer-policy', 'no-referrer')
      const params = new URLSearchParams(req.url?.split('?')[1])
      if (
        consumed ||
        req.method !== 'GET' ||
        req.headers.host !== callback.host ||
        !req.url?.startsWith(callback.pathname + '?') ||
        params.getAll('state').length !== 1 ||
        params.get('state') !== state
      ) {
        res.writeHead(400).end('Invalid callback.')
        return
      }
      consumed = true
      const code = params.get('code')
      if (!code || params.has('error') || params.getAll('code').length !== 1) {
        res.writeHead(400).end('Authorization cancelled.')
        cancel()
        return
      }
      res.end('Return to the terminal to check the account connection.')
      pending.resolve(code)
    })
    signal.addEventListener('abort', cancel, { once: true })
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: callback.href,
      scope: scopes.join(' '),
      state,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    })
    ready('https://x.com/i/oauth2/authorize?' + query)
    const client = xClient(signal, transport)
    const token = await client.exchange(clientId, {
      grant_type: 'authorization_code',
      redirect_uri: callback.href,
      code: await pending.promise,
      code_verifier: verifier,
    })
    const user = await client.user(token.access_token)
    if (!token.refresh_token) throw new Error('Missing offline access')
    store.connect({ project, clientId, ...user, refresh: token.refresh_token })
  } finally {
    signal.removeEventListener('abort', cancel)
    server.close()
    server.closeAllConnections()
  }
}
