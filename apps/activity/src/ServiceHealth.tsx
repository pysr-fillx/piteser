import { useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  Cable,
  CalendarClock,
  ChevronDown,
  Gauge,
  Inbox,
  PanelsTopLeft,
  Server,
  UsersRound,
  type LucideIcon,
} from 'lucide-react'
import {
  healthResult,
  sampleLimit,
  type Health,
  type MeasuredEndpoint,
} from '@piteser/core/operations/health'
import { Badge, Card, QueryState, href, useDomain } from '@piteser/dashboard'
import { cn } from '@piteser/ui'

const icons: Record<MeasuredEndpoint, LucideIcon> = {
  activity: Activity,
  work: PanelsTopLeft,
  intake: Inbox,
  agents: UsersRound,
  automations: CalendarClock,
  tools: Cable,
}

type Measurement = Health['routes'][number]
const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' })

function Endpoint({ route, slowest }: { route: Measurement; slowest: number }) {
  const { domain, count, invalid, errors, p95, lastCode, lastAt } = route
  const Icon = icons[domain]
  return (
    <li>
      <a
        href={href(domain)}
        className="group grid grid-cols-[minmax(0,1fr)_5rem] items-center gap-x-2 gap-y-1 px-3 py-2 hover:bg-muted focus-visible:-outline-offset-2"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Icon aria-hidden className="size-3.5 text-primary" />
          <span className="font-medium capitalize group-hover:underline">{domain}</span>
          <span className="rounded bg-secondary px-1.5 font-medium text-muted-foreground">
            {count}
            <span className="sr-only"> requests</span>
          </span>
        </span>
        <span className="text-right font-medium">
          <span className="sr-only">p95 response time </span>
          {p95 === undefined ? '—' : p95 + ' ms'}
        </span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
          {lastAt !== undefined && lastCode !== undefined ? (
            <span>
              <span className="sr-only">Last response </span>
              <span
                className={cn(
                  'font-medium',
                  lastCode >= 500
                    ? 'text-destructive'
                    : lastCode >= 400
                      ? 'text-amber-700 dark:text-amber-300'
                      : 'text-primary',
                )}
              >
                {lastCode}
              </span>
              {' · '}
              <time
                dateTime={new Date(lastAt).toISOString()}
                title={new Date(lastAt).toLocaleString()}
              >
                {time.format(lastAt)}
              </time>
            </span>
          ) : (
            'No samples'
          )}
          {!!invalid && <Badge tone="warning">{invalid} 4xx</Badge>}
          {!!errors && <Badge tone="danger">{errors} 5xx</Badge>}
        </span>
        <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-secondary">
          <span
            className="block h-full rounded-full bg-primary/80"
            style={{ width: ((p95 ?? 0) / slowest) * 100 + '%' }}
          />
        </span>
      </a>
    </li>
  )
}

function Measurements({ health }: { health: Health }) {
  const { routes, since } = health
  const slowest = Math.max(1, ...routes.map((route) => route.p95 ?? 0))
  const total = routes.reduce((sum, row) => sum + row.count, 0)
  const invalid = routes.reduce((sum, row) => sum + row.invalid, 0)
  const errors = routes.reduce((sum, row) => sum + row.errors, 0)
  return (
    <>
      <div className="grid gap-1.5 px-3 pb-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="mr-auto font-medium">
            {total} {total === 1 ? 'request' : 'requests'}
          </span>
          <Badge tone={invalid ? 'warning' : 'neutral'}>{invalid} 4xx</Badge>
          <Badge tone={errors ? 'danger' : 'neutral'}>{errors} 5xx</Badge>
        </div>
        <div className="flex h-1.5 overflow-hidden rounded-full bg-secondary" aria-hidden>
          {!!total && (
            <>
              <span className="bg-primary" style={{ flex: total - invalid - errors }} />
              <span className="bg-amber-500" style={{ flex: invalid }} />
              <span className="bg-red-500" style={{ flex: errors }} />
            </>
          )}
        </div>
        <p className="text-muted-foreground">
          Up to {sampleLimit} requests per endpoint since {new Date(since).toLocaleString()}.
        </p>
      </div>
      <div className="flex items-center justify-between gap-2 bg-secondary/60 px-3 py-1.5 font-medium text-muted-foreground">
        <span>Endpoint · last response</span>
        <span
          title="95th percentile compared with the slowest endpoint"
          className="inline-flex items-center gap-1"
        >
          <Gauge aria-hidden className="size-3.5" /> p95
        </span>
      </div>
      <ul aria-label="HTTP requests by endpoint" className="divide-y">
        {routes.map((route) => (
          <Endpoint key={route.domain} route={route} slowest={slowest} />
        ))}
      </ul>
      <p className="border-t px-3 py-2 text-muted-foreground">
        A check can return HTTP 200 even if a provider refused access.{' '}
        <a
          className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
          href={href('tools')}
        >
          Check access in Tools <ArrowUpRight className="size-3" aria-hidden />
        </a>
      </p>
    </>
  )
}

export function ServiceHealth() {
  // The shell may have sampled health before the previous view sent its requests.
  const query = useDomain('health', healthResult, {}, { refetchOnMount: 'always' })
  const [expanded, setExpanded] = useState(false)
  const failures = query.data?.routes.reduce((sum, route) => sum + route.errors + route.invalid, 0)
  return (
    <aside
      aria-label="Dashboard API health"
      className="min-w-0 @min-[56rem]/dashboard:sticky @min-[56rem]/dashboard:top-3 @min-[56rem]/dashboard:order-last"
    >
      <Card className="text-xs tabular-nums">
        <div className="flex min-h-10 items-center gap-1.5 px-3">
          <Server aria-hidden className="size-4 shrink-0 text-primary" />
          <h2 className="text-sm font-semibold">Dashboard API health</h2>
          {query.error ? (
            <Badge tone="danger">Unavailable</Badge>
          ) : (
            !!failures && (
              <Badge tone="warning">
                {failures} {failures === 1 ? 'error' : 'errors'}
              </Badge>
            )
          )}
          <button
            type="button"
            className="ml-auto grid size-8 shrink-0 place-items-center rounded-lg hover:bg-accent @min-[56rem]/dashboard:hidden"
            aria-label="Endpoint measurements"
            aria-expanded={expanded}
            aria-controls="endpoint-measurements"
            onClick={() => setExpanded(!expanded)}
          >
            <ChevronDown aria-hidden className={cn('size-4', expanded && 'rotate-180')} />
          </button>
        </div>
        <div
          id="endpoint-measurements"
          className={cn(!expanded && '@max-[56rem]/dashboard:hidden')}
        >
          {query.error || !query.data ? (
            <QueryState query={query} />
          ) : (
            <Measurements health={query.data} />
          )}
        </div>
      </Card>
    </aside>
  )
}
