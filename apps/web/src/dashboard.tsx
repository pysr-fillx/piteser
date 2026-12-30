import {
  Component,
  lazy,
  Suspense,
  useLayoutEffect,
  useRef,
  type ComponentType,
  type ReactNode,
} from 'react'
import { useIsFetching, useQueryClient, type Query } from '@tanstack/react-query'
import type { Domain } from '@piteser/core/operations'
import { healthResult } from '@piteser/core/operations/health'
import { EmptyState, useDomain } from '@piteser/dashboard'
import { Button, cn } from '@piteser/ui'
import type { WorkProps } from '@piteser/work'
import { FlaskConical, RefreshCw, UsersRound } from 'lucide-react'

const Work = lazy(() => import('@piteser/work'))
const pages = {
  intake: ['Intake', lazy(() => import('@piteser/intake'))],
  agents: ['Agents', lazy(() => import('@piteser/agents'))],
  automations: ['Automations', lazy(() => import('@piteser/automations'))],
  activity: ['Event log', lazy(() => import('@piteser/activity'))],
  tools: ['Connections', lazy(() => import('@piteser/tools'))],
} as const satisfies Record<Exclude<Domain, 'work'>, [string, ComponentType]>

// A tab may outlive the deployment that served its entry script. Keep the
// sidebar and editor available if a lazy view has been replaced on the host.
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
          Reload view
        </a>
      </EmptyState>
    )
  }
}

export type Connection = 'connecting' | 'live' | 'offline'
function Status({ connection, board }: { connection: Connection; board: boolean }) {
  const client = useQueryClient()
  const health = useDomain('health', healthResult, {})
  const predicate = ({ queryKey: [key] }: Query) =>
    key === 'operations' || (board && (key === 'workspace' || key === 'discussion'))
  const fetching = useIsFetching({ predicate }) > 0
  const active = client.getQueryCache().findAll({ type: 'active', predicate })
  const lastSync = Math.max(0, ...active.map((q) => q.state.dataUpdatedAt))
  const error = active.some((q) => q.state.status === 'error')
  const live = connection === 'live' && !error
  const label = error
    ? 'Refresh failed'
    : connection === 'offline'
      ? 'Reconnecting'
      : live
        ? 'Live'
        : 'Connecting'
  return (
    <div className="flex shrink-0 items-center gap-2.5 text-xs">
      {health.data?.simulated && (
        <span className="inline-flex items-center gap-1 rounded-md bg-violet-500/10 px-1.5 py-1 font-medium text-violet-700 dark:text-violet-300">
          <FlaskConical aria-hidden className="size-3.5" /> Demo
        </span>
      )}
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <span
          aria-hidden
          className={cn('size-1.5 rounded-full', live ? 'bg-emerald-500' : 'bg-amber-500')}
        />
        {label}
        {!!lastSync && (
          <time
            className="hidden tabular-nums sm:inline"
            dateTime={new Date(lastSync).toISOString()}
          >
            {new Date(lastSync).toLocaleTimeString()}
          </time>
        )}
      </span>
      <Button
        variant="outline"
        size="icon-sm"
        className="rounded-lg bg-card"
        aria-label="Refresh data"
        disabled={fetching}
        onClick={() => void client.invalidateQueries({ predicate })}
      >
        <RefreshCw aria-hidden className={cn('size-4', fetching && 'animate-spin')} />
      </Button>
    </div>
  )
}

export function Dashboard({
  domain,
  visit,
  connection,
  manage,
  work,
}: {
  domain: Domain
  visit: number
  connection: Connection
  manage: () => void
  work: WorkProps
}) {
  const [title, Page] = domain === 'work' ? (['Work', null] as const) : pages[domain]
  const content = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    const previous = document.title
    document.title = title + ' · Piteser'
    // A cached Board discussion can already have focused the requested result.
    if (visit && !content.current?.contains(document.activeElement)) {
      heading.current?.focus({ preventScroll: true })
    }
    return () => {
      document.title = previous
    }
  }, [title, visit])
  return (
    <div className="dashboard-scroll">
      <div ref={content} className="dashboard-content">
        <header className="dashboard-heading">
          <h1 ref={heading} tabIndex={-1} className="outline-none">
            {title}
          </h1>
          {domain === 'agents' && (
            <Button variant="outline" className="manage-agents bg-card" onClick={manage}>
              <UsersRound />
              Manage agents
            </Button>
          )}
          <Status connection={connection} board={domain === 'work' && work.view === 'board'} />
        </header>
        <PageBoundary>
          <Suspense
            fallback={
              <p className="py-12 text-center text-muted-foreground" role="status">
                Loading…
              </p>
            }
          >
            {Page ? <Page /> : <Work {...work} />}
          </Suspense>
        </PageBoundary>
      </div>
    </div>
  )
}
