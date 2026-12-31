import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { z } from 'zod'
import { workCommand, type WorkCommand } from '@piteser/core/work'
import { participationCommand, type ParticipationCommand } from '@piteser/core/participation'
import { discussionCommand, type DiscussionCommand } from '@piteser/core/discussion'
import { activeRun, runCommand, type RunCommand } from '@piteser/core/runs'
import { requestCommand, type RequestCommand } from '@piteser/core/request'
import {
  workDetail,
  workDirectory,
  workList,
  requestList,
  requestDetail,
  type RequestFilter,
  type WorkFilter,
} from '../../work-contract.ts'
import { checkResponse } from '../data.ts'

export async function read<T>(url: string, signal: AbortSignal, schema: z.ZodType<T>) {
  const response = await fetch(url, {
    signal,
    cache: 'no-store',
    redirect: 'error',
    headers: { 'x-piteser': 'messages' },
  })
  checkResponse(response, 'Could not load this view.')
  return schema.parse(await response.json())
}
function useList<T extends { next: number | null }>(
  resource: string,
  schema: z.ZodType<T>,
  filter: string,
  q: string,
  event?: number,
  enabled = true,
) {
  return useInfiniteQuery({
    queryKey: ['work', resource, 'list', filter, q, event],
    initialPageParam: 0,
    refetchInterval: 15000,
    enabled,
    queryFn({ signal, pageParam }) {
      const params = new URLSearchParams({ filter, q, offset: String(pageParam) })
      if (event) params.set('event', String(event))
      return read('/api/' + resource + '?' + params, signal, schema)
    },
    getNextPageParam: (last) => last.next,
    retry: false,
    gcTime: 0,
  })
}
export function useWorkDirectory(enabled: boolean) {
  return useQuery({
    queryKey: ['work', 'agents'],
    enabled,
    queryFn: ({ signal }) => read('/api/work/agents', signal, workDirectory),
    retry: false,
    gcTime: 0,
  })
}
export function useWorkList(filter: WorkFilter, q: string, event?: number, enabled = true) {
  return useList('work', workList, filter, q, event, enabled)
}
export function useRequestList(filter: RequestFilter, q: string, event?: number, enabled = true) {
  return useList('requests', requestList, filter, q, event, enabled)
}

function useItem<T>(
  resource: string,
  schema: z.ZodType<T>,
  id: number | undefined,
  interval?: (data: T) => number | false,
) {
  return useQuery<T>({
    queryKey: ['work', resource, 'item', id],
    enabled: !!id,
    refetchInterval: ({ state }) => (state.data && interval ? interval(state.data) : false),
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) => read('/api/' + resource + '/' + id, signal, schema),
  })
}
export function useWorkItem(id: number | undefined, live = false) {
  const client = useQueryClient()
  const result = useItem('work', workDetail, id, (data) => {
    if (
      data.agents.some((agent) => agent.history[0]?.action === 'pending') ||
      data.discussion.pending ||
      data.runs.items.some(activeRun)
    )
      return 1500
    return live || data.runs.automatic ? 15000 : false
  })
  const joined = result.data?.agents.filter((a) => a.participation?.status === 'joined').length
  const version = result.data?.item.version
  const previous = useRef<{
    id: number | undefined
    joined: number | undefined
    version: number | undefined
  }>(undefined)
  useEffect(() => {
    if (
      previous.current &&
      previous.current.id === id &&
      previous.current.joined !== undefined &&
      (previous.current.joined !== joined || previous.current.version !== version)
    )
      void client.invalidateQueries({ queryKey: ['work', 'work', 'list'] })
    previous.current = { id, joined, version }
  }, [id, joined, version, client])
  return result
}
export function useRequestItem(id: number | undefined) {
  return useItem('requests', requestDetail, id)
}

type Action<T> = T extends { commandId: string } ? Omit<T, 'commandId'> : never
function useSave<
  T extends WorkCommand | RequestCommand | ParticipationCommand | DiscussionCommand | RunCommand,
>(resource: string, schema: z.ZodType<T>, saved?: (id: number) => void) {
  const client = useQueryClient()
  const last = useRef<{ body: string; id: string } | null>(null)
  return useMutation({
    retry: false,
    async mutationFn(change: Action<T>) {
      // A retry after a lost response keeps the original command ID.
      const body = JSON.stringify(change)
      if (last.current?.body !== body) last.current = { body, id: crypto.randomUUID() }
      const command = schema.safeParse({ ...change, commandId: last.current.id })
      if (!command.success) throw new Error('Check the required fields, dates and text lengths.')
      const response = await fetch('/api/' + resource, {
        method: 'POST',
        redirect: 'error',
        headers: { 'x-piteser': 'messages', 'content-type': 'application/json' },
        body: JSON.stringify(command.data),
      })
      if (response.status === 409 || response.status === 404) {
        void client.invalidateQueries({ queryKey: ['work'] })
        const result = z.object({ error: z.string() }).parse(await response.json())
        throw new Error(result.error)
      }
      checkResponse(response, 'Could not save the change. Try again.')
      return z.object({ id: z.int().positive() }).parse(await response.json()).id
    },
    async onSuccess(id, change) {
      last.current = null
      await client.invalidateQueries({ queryKey: ['work'] })
      if (change.action === 'create' && !change.origin)
        void client.invalidateQueries({ queryKey: ['events'] })
      saved?.(id)
    },
  })
}
export function useSaveWork(saved?: (id: number) => void) {
  return useSave<WorkCommand>('work', workCommand, saved)
}
export function useSaveRequest(saved?: (id: number) => void) {
  return useSave<RequestCommand>('requests', requestCommand, saved)
}

export function useSaveParticipation(saved?: (id: number) => void) {
  return useSave<ParticipationCommand>('participation', participationCommand, saved)
}
export function useSaveDiscussion() {
  return useSave<DiscussionCommand>('discussion', discussionCommand)
}
export function useSaveRun() {
  return useSave<RunCommand>('runs', runCommand)
}
