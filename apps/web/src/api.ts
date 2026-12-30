import { QueryClient } from '@tanstack/react-query'
import type { IntakeResult } from '@piteser/core/operations/intake'
import { readReply, runInput } from '@piteser/ag-ui'
import type {
  Ask,
  Command,
  Discussion,
  HistoryPage,
  HistoryQuery,
  MemoryHistoryPreview,
  NotificationPreferences,
  NotificationTiming,
  Thread,
  TimelinePage,
  Workspace,
} from '@piteser/core'

export const queries = new QueryClient({
  defaultOptions: { queries: { retry: false, networkMode: 'always', staleTime: 15000 } },
})
export type PushSettings = { publicKey: string; subscribed: boolean }

async function request(path: string, method = 'GET', input?: unknown, signal?: AbortSignal) {
  const res = await fetch('/api/' + path, {
    method,
    cache: 'no-store',
    credentials: 'same-origin',
    ...(signal ? { signal } : {}),
    ...(input === undefined
      ? {}
      : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }),
  }).catch(() => {
    throw new Error('Cannot reach Piteser. Check your connection and try again.')
  })
  if (!res.ok) {
    if (res.status === 401 && path !== 'session') setPaired(false)
    const reason = await res.json().catch(() => null)
    throw new Error(reason?.error ?? 'Something went wrong. Please try again.')
  }
  return res
}

async function json<T>(path: string, method?: string, value?: unknown): Promise<T> {
  return (await request(path, method, value)).json()
}

export const api = {
  session: () => json<{ paired: boolean }>('session'),
  pair: (code: string) => json('session', 'POST', { code }),
  logout: () => json('session', 'DELETE'),
  workspace: () => json<Workspace>('state'),
  timeline: async (before: number | undefined, signal: AbortSignal): Promise<TimelinePage> =>
    (await request('timeline', 'POST', { before }, signal)).json(),
  searchHistory: async (input: HistoryQuery, signal: AbortSignal): Promise<HistoryPage> =>
    (await request('history/search', 'POST', input, signal)).json(),
  memoryHistory: async (signal: AbortSignal): Promise<MemoryHistoryPreview> =>
    (await request('memory/history', 'GET', undefined, signal)).json(),
  discussion: (id: string) => json<Discussion>('discussions/' + id),
  thread: async (id: string, signal?: AbortSignal): Promise<Thread> =>
    (await request('threads/' + id, 'GET', undefined, signal)).json(),
  directReceipt: (thread: string, entry: string) =>
    json<IntakeResult>('operations/intake', 'POST', {
      focus: { kind: 'thread', id: thread, entry },
    }),
  run: async (input: Ask, update: (delta: string) => void, signal: AbortSignal) => {
    const res = await request('agent', 'POST', runInput(input), signal)
    await readReply(res, update)
  },
  dispatch: (command: Command) =>
    json<{ message: string }>('commands', 'POST', { requestId: crypto.randomUUID(), command }),
  push: () => json<PushSettings>('notifications'),
  notificationPreferences: () => json<NotificationPreferences>('notifications/preferences'),
  saveNotificationPreferences: (settings: NotificationTiming) =>
    json<NotificationPreferences>('notifications/preferences', 'POST', settings),
  subscribe: (sub: PushSubscription) => json('notifications', 'POST', sub),
  unsubscribe: () => json('notifications', 'DELETE'),
  test: () => json<{ accepted: boolean }>('notifications/test', 'POST'),
}

export function setPaired(paired: boolean) {
  queries.setQueryData(['session'], { paired })
}
export const ownerGuideKey = 'scribe:owner-guide'
export function clearWorkspace() {
  try {
    localStorage.removeItem(ownerGuideKey)
  } catch {
    /* Storage can be disabled. */
  }
  queries.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' })
  sessionStorage.removeItem('thread')
  sessionStorage.removeItem('activity-thread')
  sessionStorage.removeItem('chat-bot')
  sessionStorage.removeItem('chat-project')
  sessionStorage.removeItem('workspace-project')
  sessionStorage.removeItem('room-models')
  sessionStorage.removeItem('view')
  sessionStorage.removeItem('private-view')
  sessionStorage.removeItem('sidebar-open')
  sessionStorage.removeItem('inbox-history')
  sessionStorage.removeItem('discussion')
  sessionStorage.removeItem('piteser:update-drafts')
}

export async function refresh() {
  // Invalidation reuses an in-flight first read when there is no cached data.
  // That read can still say "running" after the stream has finished. Drop it
  // so the latest revision wins on both the sending and observing devices.
  await queries.cancelQueries({
    queryKey: ['thread'],
    fetchStatus: 'fetching',
    predicate: (q) => q.state.data === undefined,
  })
  return queries.invalidateQueries({
    predicate: (q) =>
      ['thread', 'discussion', 'workspace', 'timeline'].includes(String(q.queryKey[0])),
  })
}
