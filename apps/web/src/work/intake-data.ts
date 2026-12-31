import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import {
  intakeOptions,
  intakePage,
  type IntakeCommand,
  type IntakeFilter,
} from '../../intake-contract.ts'
import { receipt } from '../../contract.ts'
import { checkResponse } from '../data.ts'
import { read } from './data.ts'

export function useIntakeOptions() {
  return useQuery({
    queryKey: ['intake-options'],
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) => read('/api/intake/options', signal, intakeOptions),
  })
}
export function useIntakeCount() {
  return useQuery({
    queryKey: ['work', 'intake', 'count'],
    refetchInterval: 15000,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) => read('/api/intake/count', signal, z.object({ review: z.int() })),
  })
}
export function useIntake(filter: IntakeFilter, policy: number | undefined) {
  return useInfiniteQuery({
    queryKey: ['work', 'intake', filter, policy],
    refetchInterval: 10000,
    initialPageParam: null as number | null,
    retry: false,
    gcTime: 0,
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams({ filter })
      if (pageParam) params.set('before', String(pageParam))
      if (policy) params.set('policy', String(policy))
      return read('/api/intake?' + params, signal, intakePage)
    },
    getNextPageParam: (page) => page.next,
  })
}
export function useIntakeEvents(id: number) {
  return useQuery({
    queryKey: ['work', 'intake', 'events', id],
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) => read('/api/intake/' + id + '/events', signal, z.array(receipt)),
  })
}
export function useIntakeSave() {
  const client = useQueryClient()
  return useMutation({
    retry: false,
    async mutationFn(command: IntakeCommand) {
      const response = await fetch('/api/intake', {
        method: 'POST',
        redirect: 'error',
        headers: { 'x-piteser': 'messages', 'content-type': 'application/json' },
        body: JSON.stringify(command),
      })
      if (response.status === 409 || response.status === 400) {
        const data = z.object({ error: z.string() }).parse(await response.json())
        throw new Error(data.error)
      }
      checkResponse(response, 'Couldn’t save the change. Check your connection and try again.')
    },
    onSettled: () => client.invalidateQueries({ queryKey: ['work'] }),
  })
}
