import { z } from 'zod'

const id = z.string().regex(/^[1-9]\d{0,19}$/)
const token = z.string().min(1).max(8192)
const credentials = z.object({
  access_token: token,
  refresh_token: token.optional(),
  scope: z.string().optional(),
})
const identity = z.object({
  data: z.object({ id, username: z.string().regex(/^[A-Za-z0-9_]{1,15}$/) }),
})
const created = z.object({ data: z.object({ id }) })

export const scopes = ['tweet.read', 'tweet.write', 'users.read', 'offline.access']
export class AuthorizationError extends Error {}
export type Delivery =
  | { status: 'posted'; postId: string }
  | { status: 'rejected'; http: number }
  | { status: 'unknown' }

// OAuth 2 public client. Neither release notes nor caller input can select a URL.
export function xClient(signal: AbortSignal, transport: typeof fetch = fetch) {
  const request = (path: string, init: RequestInit) =>
    transport('https://api.x.com/2/' + path, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    })

  async function exchange(clientId: string, fields: Record<string, string>) {
    const response = await request('oauth2/token', {
      method: 'POST',
      body: new URLSearchParams({ client_id: clientId, ...fields }),
    })
    if ([400, 401, 403].includes(response.status)) throw new AuthorizationError()
    if (!response.ok) throw new Error('X authorization unavailable')
    const result = credentials.parse(await response.json())
    const allowed = result.scope?.split(' ')
    if (allowed && !scopes.every((value) => allowed.includes(value))) throw new AuthorizationError()
    return result
  }

  async function user(access: string) {
    const response = await request('users/me', { headers: { authorization: 'Bearer ' + access } })
    if ([401, 403].includes(response.status)) throw new AuthorizationError()
    if (!response.ok) throw new Error('X account unavailable')
    return identity.parse(await response.json()).data
  }

  async function post(access: string, key: string, text: string): Promise<Delivery> {
    try {
      const response = await request('tweets', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + access,
          'content-type': 'application/json',
          'idempotency-key': key,
        },
        body: JSON.stringify({ text }),
      })
      if (response.status === 201)
        return { status: 'posted', postId: created.parse(await response.json()).data.id }
      if (response.status >= 400 && response.status < 500 && response.status !== 408)
        return { status: 'rejected', http: response.status }
    } catch {
      // The service may have published before a timeout or an unreadable response.
    }
    return { status: 'unknown' }
  }

  return { exchange, user, post }
}
