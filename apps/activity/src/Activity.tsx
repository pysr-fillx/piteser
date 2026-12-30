import { useState } from 'react'
import { id } from '@piteser/core'
import {
  activityResult,
  activityStage,
  type ActivityQuery,
  type ActivitySelection,
} from '@piteser/core/operations/activity'
import { workRef, workSource } from '@piteser/core/operations/work'
import {
  Card,
  Delivery,
  SourceIcon,
  EmptyState,
  href,
  QueryState,
  replaceSearch,
  sourceLabels,
  stages,
  StageFlow,
  useDomain,
  WorkBadge,
} from '@piteser/dashboard'
import { Button, cn } from '@piteser/ui'
import {
  ArrowLeft,
  ArrowUpRight,
  Bot,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Inbox,
  X,
} from 'lucide-react'
import { EventHistory, intakeLink, Overview, workLabels } from './history.tsx'
import { ServiceHealth } from './ServiceHealth.tsx'

function WorkTrace({ item }: { item: ActivitySelection }) {
  const { kind, id, status, agents, intake, automation } = item
  return (
    <Card
      className={cn(
        'grid min-w-0 items-center gap-3 p-3',
        item.delivery && '@min-[720px]/dashboard:grid-cols-[minmax(0,1.7fr)_minmax(15rem,1fr)]',
      )}
    >
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-semibold">Work trace</h2>
          <WorkBadge status={status} />
          <a
            className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            href={href('activity')}
          >
            <ArrowLeft aria-hidden className="size-3.5" /> All activity
          </a>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <SourceIcon source={item.source} />
          {sourceLabels[item.source]} · {workLabels[kind]}
          <code className="text-muted-foreground" title={id}>
            {id.length > 12 ? '…' + id.slice(-8) : id}
          </code>
          <span className="text-muted-foreground">{item.detail}</span>
        </div>
        {agents.length > 0 && (
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {agents.map(({ id: agent, name, role }) => (
              <a
                key={agent + role}
                className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline"
                href={href('agents', { id: agent })}
              >
                <Bot className="size-4" aria-hidden /> {name}{' '}
                <span className="text-muted-foreground">{role}</span>
              </a>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" asChild>
            <a href={href('work', { kind, id })}>
              Open work <ArrowUpRight aria-hidden />
            </a>
          </Button>
          {intake && (
            <Button size="sm" variant="outline" asChild>
              <a href={intakeLink(intake)}>
                <Inbox aria-hidden /> View source
              </a>
            </Button>
          )}
          {automation && (
            <Button size="sm" variant="outline" asChild>
              <a href={href('automations', automation)}>
                <CalendarClock aria-hidden /> Trigger
              </a>
            </Button>
          )}
        </div>
      </div>
      {item.delivery && (
        <div className="grid min-w-0 gap-2 border-t pt-3 @min-[720px]/dashboard:border-t-0 @min-[720px]/dashboard:border-l @min-[720px]/dashboard:pt-0 @min-[720px]/dashboard:pl-4">
          <Delivery summary={item.delivery} />
          {item.routing && <p className="text-xs text-muted-foreground">{item.routing}</p>}
        </div>
      )}
    </Card>
  )
}

const selectClass = 'h-9 min-w-0 rounded-lg border border-input bg-background px-2 text-sm'
type Filters = Pick<ActivityQuery, 'stage' | 'source'>

export default function Activity() {
  const params = new URLSearchParams(location.search)
  const work = workRef.safeParse({ kind: params.get('kind'), id: params.get('id') }).data
  const attempt = id.safeParse(params.get('attempt')).data
  const [filters, setFilters] = useState<Filters>(() => ({
    stage: activityStage.safeParse(params.get('stage')).data,
    source: work ? undefined : workSource.safeParse(params.get('source')).data,
  }))
  const [pages, setPages] = useState<number[]>([])
  const invalid =
    ((params.has('kind') || params.has('id')) && !work) ||
    (params.has('attempt') && (!attempt || !work || filters.stage !== 'delivery'))
  const input: ActivityQuery = { ...filters, work, attempt, before: pages.at(-1) }
  const query = useDomain('activity', activityResult, input, { enabled: !invalid })
  const { data } = query
  if (invalid || (work && data && !data.selected)) {
    return (
      <EmptyState
        title={params.has('attempt') ? 'Reply unavailable' : 'Work unavailable'}
        description={
          params.has('attempt')
            ? 'This reply could not be found for the selected work.'
            : 'This work reference is unavailable in the current workspace.'
        }
      >
        <Button size="sm" variant="outline" asChild>
          <a href={href('activity')}>
            <ArrowLeft aria-hidden /> All activity
          </a>
        </Button>
      </EmptyState>
    )
  }
  function filter(next: Filters) {
    setFilters(next)
    setPages([])
    replaceSearch({ ...work, stage: next.stage, source: next.source })
  }
  const { stage, source } = filters
  const next = data?.next
  return (
    <div className="space-y-2.5">
      {data?.selected && <WorkTrace item={data.selected} />}
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Activity stage"
          value={stage ?? ''}
          className={selectClass}
          onChange={(event) =>
            filter({ source, stage: activityStage.safeParse(event.target.value).data })
          }
        >
          <option value="">All stages</option>
          {activityStage.options.map((key) => (
            <option key={key} value={key}>
              {stages[key].label}
            </option>
          ))}
        </select>
        {!work && (
          <select
            aria-label="Work source"
            value={source ?? ''}
            className={selectClass}
            onChange={(event) =>
              filter({ stage, source: workSource.safeParse(event.target.value).data })
            }
          >
            <option value="">All sources</option>
            {workSource.options.map((key) => (
              <option key={key} value={key}>
                {sourceLabels[key]}
              </option>
            ))}
          </select>
        )}
        {attempt && (
          <Button variant="outline" size="sm" onClick={() => filter({ stage })}>
            All deliveries for this work
          </Button>
        )}
        {(stage || source) && (
          <Button variant="ghost" size="sm" onClick={() => filter({})}>
            <X aria-hidden /> Clear
          </Button>
        )}
        {!stage && data && data.entries.length > 0 && (
          <StageFlow entries={data.entries} inspect={(next) => filter({ source, stage: next })} />
        )}
        {pages.length > 0 && (
          <Button className="ml-auto" size="sm" variant="outline" onClick={() => setPages([])}>
            Latest events
          </Button>
        )}
      </div>
      <div className="grid min-w-0 items-start gap-2.5 @min-[56rem]/dashboard:grid-cols-[minmax(0,1fr)_19rem] @min-[86rem]/dashboard:grid-cols-[minmax(0,1fr)_21rem]">
        <ServiceHealth />
        <div className="min-w-0 space-y-2.5">
          {query.error || !data ? (
            <QueryState query={query} />
          ) : data.entries.length ? (
            <>
              <Overview data={data} />
              <EventHistory entries={data.entries} selected={data.selected} />
            </>
          ) : (
            <EmptyState
              title={source || stage ? 'No matching events' : 'No events yet'}
              description={
                pages.length
                  ? 'Return to the latest events.'
                  : source || stage
                    ? 'Change or clear the filters to see more activity.'
                    : 'Activity will appear here as work arrives.'
              }
            />
          )}
          {data && (next || pages.length > 0) && (
            <nav
              className="flex flex-wrap items-center justify-center gap-3"
              aria-label="Activity pages"
            >
              <Button
                size="sm"
                variant="outline"
                disabled={!pages.length}
                onClick={() => setPages(pages.slice(0, -1))}
              >
                <ChevronLeft aria-hidden /> Newer
              </Button>
              <span className="text-xs text-muted-foreground tabular-nums">
                Page {pages.length + 1}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={!next}
                onClick={() => next && setPages([...pages, next])}
              >
                Older <ChevronRight aria-hidden />
              </Button>
            </nav>
          )}
        </div>
      </div>
    </div>
  )
}
