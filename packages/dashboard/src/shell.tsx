import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { domainPath, type Domain } from '@piteser/core/operations'
import { healthResult } from '@piteser/core/operations/health'
import { useDomain } from './api.ts'
import { Button, cn } from '@piteser/ui'
import {
  Activity,
  ArrowLeft,
  Cable,
  CalendarClock,
  FlaskConical,
  Inbox,
  Layers,
  PanelsTopLeft,
  RefreshCw,
  UsersRound,
  type LucideIcon,
} from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useRevisionStream } from './stream.ts'
import { EmptyState } from './index.tsx'
import './theme.css'

export { useConsoleRoute } from './navigation.ts'

const sections: Record<Domain, [string, LucideIcon, string]> = {
  work: ['Work', PanelsTopLeft, 'Follow outcomes, owners and progress across sources.'],
  intake: ['Intake', Inbox, 'Inspect arrivals, original messages and conversation history.'],
  agents: ['Agents', UsersRound, 'See who owns each assignment and where they can help.'],
  tools: ['Tools', Cable, 'Inspect available capabilities and check authorization.'],
  automations: [
    'Automations',
    CalendarClock,
    'Trace triggers, scheduled runs and workflow results.',
  ],
  activity: [
    'Activity',
    Activity,
    'Follow decisions, attempts and run evidence across the workspace.',
  ],
}

const groups = [
  ['Workspace', ['work', 'automations']],
  ['Inspect', ['intake', 'agents', 'tools', 'activity']],
] as const

function Navigation({ domain }: { domain: Domain }) {
  return (
    <nav aria-label="Operations" className="border-b bg-card">
      <div className="mx-auto flex max-w-[1800px] flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 sm:px-5 lg:flex-nowrap xl:gap-x-6 xl:px-6">
        <a
          className="flex shrink-0 items-center gap-2"
          href={domainPath('work')}
          aria-label="Piteser Operations"
        >
          <span className="grid size-7 place-items-center rounded-lg bg-primary text-primary-foreground">
            <Layers aria-hidden className="size-4" />
          </span>
          <span className="font-semibold tracking-tight">
            Piteser{' '}
            <span className="font-normal text-muted-foreground lg:max-xl:hidden">Operations</span>
          </span>
        </a>
        <div className="order-last grid w-full grid-cols-3 gap-1 sm:grid-cols-6 lg:order-none lg:flex lg:w-auto lg:items-center">
          {groups.map(([group, entries]) => (
            <div
              key={group}
              aria-label={group}
              role="group"
              className="contents lg:flex lg:items-center lg:gap-1 lg:border-l lg:px-2"
            >
              {group === 'Inspect' && (
                <span className="mr-1 hidden px-1 text-[11px] font-semibold tracking-widest text-muted-foreground uppercase xl:block">
                  {group}
                </span>
              )}
              {entries.map((key) => {
                const [label, Icon] = sections[key]
                return (
                  <a
                    key={key}
                    href={domainPath(key)}
                    aria-current={key === domain ? 'page' : undefined}
                    className={cn(
                      'inline-flex min-h-8 items-center justify-center gap-1 rounded-lg px-1 text-xs font-medium tracking-tight transition-colors lg:min-h-9 lg:gap-1.5 lg:px-2.5 lg:text-sm',
                      key === domain
                        ? 'bg-primary/10 text-primary'
                        : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                    )}
                  >
                    <Icon aria-hidden className="size-4 shrink-0 max-[354px]:size-3" />
                    {label}
                  </a>
                )
              })}
            </div>
          ))}
        </div>
        <a
          href="/"
          className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft aria-hidden className="size-3.5" /> Back to chat
        </a>
      </div>
    </nav>
  )
}

function Status({ connection }: { connection: ReturnType<typeof useRevisionStream> }) {
  const client = useQueryClient()
  const health = useDomain('health', healthResult, {})
  const fetching = useIsFetching() > 0
  const active = client.getQueryCache().findAll({ type: 'active' })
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
          <FlaskConical aria-hidden className="size-3.5" />
          Demo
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
        onClick={() => void client.invalidateQueries()}
      >
        <RefreshCw aria-hidden className={cn('size-4', fetching && 'animate-spin')} />
      </Button>
    </div>
  )
}

export function Shell({
  domain,
  children,
  visit,
}: {
  domain: Domain
  children: ReactNode
  visit: number
}) {
  const connection = useRevisionStream()
  const [title, Icon, description] = sections[domain]
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    document.title = title + ' · Piteser'
    if (visit) heading.current?.focus({ preventScroll: true })
  }, [title, visit])
  return (
    <div className="min-h-dvh">
      <Navigation domain={domain} />
      <main className="mx-auto w-full min-w-0 max-w-[1800px] px-3 pt-2.5 pb-8 sm:px-5 xl:px-6">
        <header className="mb-2.5 flex min-h-9 flex-wrap items-center gap-2.5">
          <h1
            ref={heading}
            tabIndex={-1}
            className="flex items-center gap-2 text-xl font-semibold tracking-tight outline-none"
          >
            <Icon aria-hidden className="size-5 text-primary" />
            {title}
          </h1>
          <p className="hidden border-l pl-2.5 text-[13px] text-muted-foreground md:block">
            {description}
          </p>
          <div className="ml-auto">
            {connection !== 'unpaired' && <Status connection={connection} />}
          </div>
        </header>
        {connection === 'unpaired' ? (
          <EmptyState
            title="Pair this device"
            description="Enter your one-time code in Piteser to return to this view."
          >
            <Button className="mt-2" asChild>
              <a href={'/#console/' + domain + location.search}>Open Piteser</a>
            </Button>
          </EmptyState>
        ) : (
          children
        )}
      </main>
    </div>
  )
}
