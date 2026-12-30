import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import type { ComponentType } from 'react'
import type { Domain } from '@piteser/core/operations'
import { Shell } from './shell.tsx'
import './theme.css'

export function mount(domain: Domain, Page: ComponentType) {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        networkMode: 'always',
        staleTime: 15_000,
        gcTime: 30_000,
        refetchInterval: 60_000,
      },
    },
  })
  const root = document.getElementById('root')
  if (!root) throw new Error('Missing application root.')
  createRoot(root).render(
    <QueryClientProvider client={client}>
      <Shell domain={domain}>
        <Page />
      </Shell>
    </QueryClientProvider>,
  )
}
