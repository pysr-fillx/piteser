import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { providerSnapshot, snapshot, type RequestParams, type Submission } from '../contract.ts'

export function checkResponse(response: Response, message: string) {
  if (response.status === 401) window.location.reload()
  if (!response.ok) throw new Error(message)
}

export function useProviders() {
  return useQuery({
    queryKey: ['providers'],
    async queryFn({ signal }) {
      const response = await fetch('/api/providers', {
        headers: { 'x-piteser': 'messages' },
        signal,
        cache: 'no-store',
        redirect: 'error',
      })
      checkResponse(response, 'Provider status unavailable')
      return providerSnapshot.parse(await response.json())
    },
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    gcTime: 0,
  })
}

export function useEvents(params: RequestParams, seconds: number, enabled = true) {
  return useInfiniteQuery({
    enabled,
    queryKey: ['events', params],
    initialPageParam: null as number | null,
    async queryFn({ pageParam, signal }) {
      const search = new URLSearchParams({ kind: params.kind })
      if (params.range) search.set('range', params.range)
      if (params.q) search.set('q', params.q)
      if (params.target) search.set('target', params.target)
      if (params.repo) search.set('repo', params.repo)
      if (params.root) search.set('root', params.root)
      if (params.group) search.set('group', params.group)
      if (params.content) search.set('content', params.content)
      if (params.room) search.set('room', String(params.room))
      if (params.thread) search.set('thread', params.thread)
      if (pageParam !== null) search.set('before', String(pageParam))
      const response = await fetch('/api/' + params.source + '?' + search, {
        headers: { 'x-piteser': 'messages' },
        signal,
        cache: 'no-store',
        redirect: 'error',
      })
      checkResponse(response, 'Journal unavailable')
      return snapshot.parse(await response.json())
    },
    getNextPageParam: (last) => last.next,
    refetchInterval: seconds ? seconds * 1000 : false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: seconds > 0,
    retry: false,
    gcTime: 0,
  })
}

export async function writeEvent(action: Submission | { cancel: string }) {
  const request =
    'cancel' in action
      ? fetch('/api/timers/' + encodeURIComponent(action.cancel), {
          method: 'DELETE',
          headers: { 'x-piteser': 'messages' },
          redirect: 'error',
        })
      : fetch('/api/events', {
          method: 'POST',
          headers: { 'x-piteser': 'messages', 'content-type': 'application/json' },
          body: JSON.stringify(action),
          redirect: 'error',
        })
  const result = await request
  checkResponse(result, 'Could not save the change.')
}
