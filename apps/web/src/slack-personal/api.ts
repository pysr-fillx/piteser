import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import type {
  ArchiveAction,
  ArchivePage,
  ArchiveQuery,
  ArchiveStatus,
} from '@piteser/slack/archive'
import type {
  DmSource,
  SlackAccount,
  SlackMessage,
  SlackPage,
  SlackRead,
  SlackRoom,
} from '@piteser/slack/personal'
import type { DmCommand, DmPreview, DmResult, DmSender } from '@piteser/slack/direct'

const base = '/api/slack-personal'
export class ReviewError extends Error {}
export type ReplyAccount = SlackAccount & { dmSender?: DmSender; dmDrafts?: boolean }
type Status =
  | { status: 'ready'; account: ReplyAccount; archive?: ArchiveStatus }
  | { status: 'off' | 'unpaired' }

async function request<T>(signal: AbortSignal | undefined, body?: object, path = ''): Promise<T> {
  const result = await fetch(body ? base + path : base + '/status', {
    headers: { 'x-piteser': 'messages', 'content-type': 'application/json' },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
    ...(signal && { signal }),
    redirect: 'error',
    cache: 'no-store',
  })
  if (result.status === 401 || result.status === 409) window.location.reload()
  if (!result.ok) {
    const delay = result.headers.get('Retry-After')
    const failure = await result.json().catch(() => null)
    if (result.status === 422 && failure?.error) throw new ReviewError(failure.error)
    throw new Error(
      delay
        ? 'Slack is busy. Try again in ' + delay + ' seconds.'
        : failure?.error || 'Could not reach Slack Personal.',
    )
  }
  return result.json()
}

export function draftDm(account: string, source: DmSource) {
  return request<{ text: string }>(
    AbortSignal.timeout(75000),
    { account, command: { action: 'draft', source } },
    '/dm',
  )
}

export function reviewDm(account: string, command: Extract<DmCommand, { action: 'review' }>) {
  return request<DmPreview>(AbortSignal.timeout(50000), { account, command }, '/dm')
}

export function decideDm(account: string, revision: string, action: 'send' | 'cancel') {
  return request<DmResult>(
    AbortSignal.timeout(65000),
    { account, command: { action, revision } },
    '/dm',
  )
}

export function useSlackStatus() {
  return useQuery({
    queryKey: ['slack-personal', 'status'],
    queryFn: ({ signal }) => request<Status>(signal),
    // Recheck the local session even when reading an older, paused page.
    refetchInterval: ({ state }) =>
      state.data?.status !== 'ready'
        ? false
        : state.data.archive?.mode === 'running'
          ? 5000
          : 30000,
    retry: false,
    gcTime: 0,
  })
}

export function useArchiveControl(account: SlackAccount) {
  const cache = useQueryClient()
  return useMutation({
    mutationFn: (action: ArchiveAction) =>
      request<ArchiveStatus>(undefined, { account: account.id, action }, '/archive'),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ['slack-personal', 'status'] })
    },
    retry: false,
    gcTime: 0,
  })
}

export function useArchiveSearch(account: SlackAccount, query: ArchiveQuery, running: boolean) {
  return useInfiniteQuery({
    queryKey: ['slack-personal', account.id, 'archive', query],
    initialPageParam: undefined as ArchivePage['next'],
    queryFn: ({ signal, pageParam }) =>
      request<ArchivePage>(
        signal,
        { account: account.id, action: 'search', ...query, before: pageParam },
        '/archive',
      ),
    getNextPageParam: (page) => page.next,
    refetchInterval: ({ state }) =>
      running && state.status === 'success' && state.data?.pages.length === 1 ? 10000 : false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    gcTime: 0,
  })
}

export function useSlackPages<T>(account: SlackAccount, query: SlackRead, live = false) {
  const feed = useInfiniteQuery({
    queryKey: ['slack-personal', account.id, query],
    enabled: query.read !== 'people' || account.people,
    initialPageParam: {} as NonNullable<SlackPage<T>['next']>,
    queryFn: ({ signal, pageParam }) =>
      request<SlackPage<T>>(signal, {
        account: account.id,
        query: { ...query, ...pageParam },
      }),
    getNextPageParam: (page) => page.next,
    // Reading older pages must not cause a replay of every page each minute.
    refetchInterval: ({ state }) =>
      live && state.status === 'success' && state.data?.pages.length === 1 ? 60000 : false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    gcTime: 0,
  })
  return {
    items:
      feed.isError && !feed.isFetchNextPageError
        ? []
        : (feed.data?.pages.flatMap((page) => page.items) ?? []),
    pending: feed.isFetching,
    error: feed.error?.message,
    more: feed.hasNextPage ? () => void feed.fetchNextPage() : undefined,
    retry: () => void (feed.isFetchNextPageError ? feed.fetchNextPage() : feed.refetch()),
  }
}

// One first page per included conversation. The reader explicitly extends
// coverage in small batches, and individual chats have independent cursors.
export function useRecent(account: SlackAccount, rooms: SlackRoom[]) {
  return useQueries({
    queries: rooms.map((room) => ({
      queryKey: ['slack-personal', account.id, 'recent', room.id],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        request<SlackPage<SlackMessage>>(signal, {
          account: account.id,
          query: { read: 'messages', channel: room.id },
        }),
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      retry: false,
      gcTime: 0,
    })),
  })
}
