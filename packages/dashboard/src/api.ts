import { useQuery } from '@tanstack/react-query'
import { domainPath, type Domain } from '@piteser/core/operations'
import type { z } from 'zod'

type Endpoint = Domain | 'health'

export function href(domain: Domain, params: Record<string, string> = {}) {
  const search = new URLSearchParams(params)
  return domainPath(domain) + (search.size ? '?' + search.toString() : '')
}

export async function postDomain<T>(
  domain: Endpoint,
  schema: z.ZodType<T>,
  input: object,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch('/api/operations/' + domain, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    ...(signal ? { signal } : {}),
  }).catch(() => {
    throw new Error('Cannot reach Piteser. Check your connection and try again.')
  })
  if (response.status === 401) {
    window.dispatchEvent(new Event('piteser-session-ended'))
    throw new Error('Pair this device again.')
  }
  if (!response.ok)
    throw new Error(
      response.status === 400 ? 'Check the selected filters.' : 'Unable to load this view.',
    )
  const result = schema.safeParse(await response.json())
  if (!result.success) throw new Error('The response format changed. Reload this page.')
  return result.data
}

// Only passive reads go through the query cache. A credential probe is an
// explicit postDomain call, never a side effect of focus or event invalidation.
export function useDomain<T>(
  domain: Endpoint,
  schema: z.ZodType<T>,
  input: object,
  options?: { enabled?: boolean; refetchOnMount?: 'always' },
) {
  return useQuery({
    gcTime: 30_000,
    refetchInterval: 60_000,
    queryKey: ['operations', domain, input],
    queryFn: ({ signal }) => postDomain(domain, schema, input, signal),
    enabled: options?.enabled ?? true,
    refetchOnMount: options?.refetchOnMount ?? true,
  })
}
