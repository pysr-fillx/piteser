import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Component, lazy, Suspense, type ComponentType, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import type { Domain } from '@piteser/core/operations'
import { Shell, useConsoleRoute } from '@piteser/dashboard/shell'
import { EmptyState } from '@piteser/dashboard'

const pages = {
  work: lazy(() => import('@piteser/work')),
  intake: lazy(() => import('@piteser/intake')),
  agents: lazy(() => import('@piteser/agents')),
  tools: lazy(() => import('@piteser/tools')),
  automations: lazy(() => import('@piteser/automations')),
  activity: lazy(() => import('@piteser/activity')),
} satisfies Record<Domain, ComponentType>

// A tab can outlive a deployment and request a chunk that no longer exists.
// Keep navigation usable and let the owner reload the current deep link.
class PageBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <EmptyState title="Couldn’t load this view" description="Reload to get the latest version.">
        <a className="mt-2 text-primary underline" href={location.href} target="_top">
          Reload console
        </a>
      </EmptyState>
    )
  }
}

function Console() {
  const { domain, key } = useConsoleRoute()
  const Page = pages[domain]
  return (
    <Shell domain={domain} visit={key}>
      <PageBoundary key={key}>
        <Suspense
          fallback={
            <div role="status" className="py-16 text-center text-muted-foreground">
              Loading…
            </div>
          }
        >
          <Page />
        </Suspense>
      </PageBoundary>
    </Shell>
  )
}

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
    <Console />
  </QueryClientProvider>,
)
