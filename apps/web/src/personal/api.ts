import type { Account, Room } from '@piteser/telegram/personal'

export type Status = {
  status: 'off' | 'unpaired' | 'login' | 'unavailable' | 'ready'
  sample: boolean
  agents?: boolean
  revision?: string
  activity?: string
}
export type Rooms = {
  status: 'ready'
  account: Account
  rooms: Room[]
  approvedCount: number
  nextOffset?: number
}
export type Target = { accountId: string; roomId: string }

export async function request(path: string, input?: object, signal?: AbortSignal) {
  const form = input instanceof FormData
  const timeout = AbortSignal.timeout(path === '/agent' ? 100000 : 70000)
  const response = await fetch('/api/telegram-personal' + path, {
    headers: {
      'x-piteser': 'messages',
      ...(!form && input && { 'content-type': 'application/json' }),
    },
    ...(input && { method: 'POST', body: form ? input : JSON.stringify(input) }),
    cache: 'no-store',
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (response.status === 401) window.location.reload()
  if (!response.ok) {
    const error = await response.json().catch(() => null)
    throw new Error(
      error?.error ||
        (response.status === 413 ? 'Choose a smaller file.' : 'Could not reach Telegram Personal.'),
    )
  }
  return response
}

export async function personal<T>(path: string, input?: object, signal?: AbortSignal): Promise<T> {
  return (await request(path, input, signal)).json()
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'Could not complete the request.'
}
