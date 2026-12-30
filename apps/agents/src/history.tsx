import { projectNames } from '@piteser/core'
import {
  assignmentPageSize,
  callLimit,
  type AgentDetail,
  type AgentExecution,
  type AgentProfile,
  type AgentsQuery,
} from '@piteser/core/operations/agents'
import { routingLabel } from '@piteser/core/operations/classification'
import {
  AgentLink,
  Badge,
  Card,
  href,
  sourceLabels,
  SourceIcon,
  WorkBadge,
} from '@piteser/dashboard'
import { Button, cn } from '@piteser/ui'
import {
  Activity,
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Clock3,
  Cpu,
  Gauge,
  History,
  ListChecks,
  Paperclip,
  Layers3,
} from 'lucide-react'

const dateTime = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})
function Moment({ at }: { at: number }) {
  const iso = new Date(at).toISOString()
  return (
    <time title={iso} dateTime={iso}>
      {dateTime.format(at)}
    </time>
  )
}

const scopes = { open: 'Open', attention: 'Attention', closed: 'Closed' }
const roles = {
  coordinator: 'Coordinator',
  specialist: 'Specialist',
  assignee: 'Assignee',
  responder: 'Responder',
}

export function Assignments({
  person,
  detail,
  input,
  select,
}: {
  person: AgentProfile
  detail: AgentDetail
  input: AgentsQuery
  select: (next: AgentsQuery) => void
}) {
  const scope = input.scope ?? 'open'
  const offset = input.offset ?? 0
  const end = offset + detail.assignments.length
  const page = (start: number) => select({ id: person.id, scope, offset: start })
  return (
    <Card role="region" aria-label="Assignments" className="min-w-0 divide-y">
      <div className="grid min-w-0 gap-1.5 px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 font-semibold">
            <ListChecks aria-hidden className="size-4 text-primary" />
            Assignments
          </h3>
          <a
            href={href('work', { agent: person.id })}
            className="flex items-center gap-1 text-xs font-medium text-primary hover:underline"
          >
            View work <ArrowUpRight aria-hidden className="size-3.5" />
          </a>
        </div>
        <div
          role="group"
          aria-label="Filter assignments"
          className="flex flex-wrap items-center gap-0.5"
        >
          {(['open', 'attention', 'closed'] as const).map((key) => (
            <Button
              key={key}
              variant={key === scope ? 'secondary' : 'ghost'}
              size="sm"
              className="h-7 px-2 text-xs pointer-coarse:h-8"
              aria-pressed={key === scope}
              onClick={() => select({ id: person.id, scope: key })}
            >
              {scopes[key]}{' '}
              <span
                className={cn(
                  'tabular-nums',
                  key === 'attention' && person.attention
                    ? 'text-amber-800 dark:text-amber-300'
                    : 'text-muted-foreground',
                )}
              >
                {person[key]}
              </span>
            </Button>
          ))}
        </div>
      </div>
      {detail.assignments.map(
        ({ kind, id, title, source, role, status, updatedAt, project, peers }) => (
          <div
            key={kind + ':' + id}
            className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-1.5 gap-y-1 px-3 py-2.5 hover:bg-muted/40"
          >
            <a
              className="flex min-w-0 items-start gap-1.5 text-[13px] font-medium leading-5 hover:text-primary hover:underline"
              href={href('work', { kind, id })}
              title={title}
            >
              <SourceIcon source={source} className="mt-0.5 size-4" />
              <span className="line-clamp-2">{title}</span>
            </a>
            <Button
              size="icon-xs"
              variant="ghost"
              className="text-muted-foreground pointer-coarse:size-8"
              title="View event log"
              asChild
            >
              <a aria-label={'Event log for ' + title} href={href('activity', { kind, id })}>
                <Activity aria-hidden className="size-4" />
              </a>
            </Button>
            <div className="col-span-2 flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1">
              <p className="text-xs leading-4.5 text-muted-foreground">
                {sourceLabels[source]}
                {project && ' · ' + projectNames[project]} · {roles[role]} ·{' '}
                <Moment at={updatedAt} />
              </p>
              <WorkBadge status={status} />
            </div>
            {peers.length > 0 && (
              <div className="col-span-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                <span className="text-muted-foreground">With</span>
                {peers.map((agent) => (
                  <AgentLink key={agent.id} agent={agent} />
                ))}
              </div>
            )}
          </div>
        ),
      )}
      {!detail.assignments.length && (
        <div className="px-3 py-4 text-center text-sm text-muted-foreground">
          {offset
            ? 'This page is empty.'
            : scope === 'attention'
              ? 'No assignments need attention.'
              : 'No ' + scope + ' assignments.'}
        </div>
      )}
      {(offset > 0 || end < detail.matching) && (
        <div className="flex items-center justify-end gap-2 p-2 text-xs text-muted-foreground">
          <span>
            {detail.assignments.length
              ? offset + 1 + '–' + end + ' of ' + detail.matching
              : 'End of list'}
          </span>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label="Previous assignments"
            disabled={offset <= 0}
            onClick={() => page(Math.max(0, offset - assignmentPageSize))}
          >
            <ChevronLeft aria-hidden />
          </Button>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label="Next assignments"
            disabled={end >= detail.matching}
            onClick={() => page(end)}
          >
            <ChevronRight aria-hidden />
          </Button>
        </div>
      )}
    </Card>
  )
}

function duration(ms: number) {
  if (ms < 1000) return ms + ' ms'
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' s'
  return Math.floor(ms / 60000) + ' min ' + Math.floor((ms / 1000) % 60) + ' s'
}

const states = {
  completed: { tone: 'success', color: 'bg-emerald-500' },
  running: { tone: 'info', color: 'bg-sky-500' },
  failed: { tone: 'danger', color: 'bg-red-500' },
  interrupted: { tone: 'warning', color: 'bg-amber-500' },
  cancelled: { tone: 'neutral', color: 'bg-slate-400' },
} as const

function elapsed({ call }: AgentExecution, observedAt: number) {
  const end = call.finishedAt ?? (call.status === 'running' ? observedAt : undefined)
  return end !== undefined && end >= call.startedAt ? end - call.startedAt : undefined
}

function Call({
  entry,
  ms,
  longest,
}: {
  entry: AgentExecution
  ms: number | undefined
  longest: number
}) {
  const { call, work } = entry
  const { evidence, usage } = call
  const label = (call.routing ? 'Routing #' : 'Run #') + entry.revision
  const { tone, color } = states[call.status]
  return (
    <details className="group min-w-0 open:bg-muted/30">
      <summary className="flex min-h-8 list-none flex-wrap items-center gap-x-2 gap-y-1 rounded-md py-1 text-xs text-muted-foreground hover:bg-muted/40 pointer-coarse:min-h-10">
        <span className="font-medium text-foreground tabular-nums">{label}</span>
        <span>
          {call.provider} / {call.model}
        </span>
        <span className="ml-auto flex items-center gap-2 tabular-nums">
          {ms !== undefined && (
            <>
              {longest > 0 && (
                <span
                  aria-hidden
                  title={'Time relative to longest listed call (' + duration(longest) + ')'}
                  className="hidden h-1.5 w-14 overflow-hidden rounded-full bg-secondary @[30rem]/calls:block"
                >
                  <span
                    className={cn('block h-full rounded-full', color)}
                    style={{ width: (ms / longest) * 100 + '%' }}
                  />
                </span>
              )}
              <span
                className="flex items-center gap-1 whitespace-nowrap"
                title={call.status === 'running' ? 'Elapsed at last refresh' : 'Model duration'}
              >
                <Clock3 aria-hidden className="size-3.5" />
                {duration(ms)}
              </span>
            </>
          )}
          <Badge className="py-0.5 capitalize" tone={tone}>
            {call.status}
          </Badge>
          <ChevronDown aria-hidden className="size-4 shrink-0 group-open:rotate-180" />
        </span>
      </summary>
      <div className="mt-2 grid min-w-0 gap-1.5 rounded-lg bg-muted p-2 text-xs leading-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium">
            {call.routing ? routingLabel(call.routing) : label + ' · Call ' + (entry.index + 1)}
          </span>
          <a
            href={href('activity', call.routing ? { ...work, stage: 'routing' } : work)}
            className="flex items-center gap-1 font-medium text-primary hover:underline"
          >
            View activity <ArrowUpRight aria-hidden className="size-3.5" />
          </a>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
          <Moment at={call.startedAt} />
          <span className="flex items-center gap-1">
            <Layers3 className="size-3.5" aria-hidden />
            {usage
              ? usage.total.toLocaleString() +
                ' tokens · ' +
                usage.input.toLocaleString() +
                ' in · ' +
                usage.output.toLocaleString() +
                ' out'
              : 'Token usage not reported'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 text-muted-foreground">
          <span className="flex items-center gap-1">
            <History aria-hidden className="size-3.5" />
            History {evidence.history}
          </span>
          <span className="flex items-center gap-1">
            <Paperclip aria-hidden className="size-3.5" />
            Files {evidence.files}
          </span>
          <span>Tasks {evidence.tasks}</span>
          <span>Memories {evidence.memories}</span>
          {evidence.project && <span>Project context</span>}
          {evidence.projectBrief && <span>Project brief</span>}
          {evidence.patch && <span>Patch request</span>}
          {evidence.slack && <span>Slack delivery {evidence.slack}</span>}
        </div>
      </div>
    </details>
  )
}

type Batch = {
  title: string
  work: AgentExecution['work']
  rows: { entry: AgentExecution; ms: number | undefined }[]
}

// Collapse consecutive calls on the same work without losing the global run order.
function batches(calls: AgentExecution[], observedAt: number) {
  const result: Batch[] = []
  for (const entry of calls) {
    const { title, work } = entry
    const previous = result.at(-1)
    const row = { entry, ms: elapsed(entry, observedAt) }
    if (previous && previous.work.kind === work.kind && previous.work.id === work.id)
      previous.rows.push(row)
    else result.push({ title, work, rows: [row] })
  }
  return result
}

export function ModelCalls({ calls, observedAt }: { calls: AgentExecution[]; observedAt: number }) {
  const groups = batches(calls, observedAt)
  const longest = Math.max(0, ...groups.flatMap((group) => group.rows.map((row) => row.ms ?? 0)))
  const complete = calls.filter(({ call }) => call.status === 'completed').length
  const usage = calls.flatMap(({ call }) => (call.usage ? [call.usage.total] : []))
  return (
    <Card role="region" aria-label="Model calls" className="@container/calls min-w-0 divide-y">
      <div className="grid min-w-0 gap-1.5 px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 font-semibold">
            <Cpu aria-hidden className="size-4 text-primary" />
            Model calls
          </h3>
          {!!calls.length && (
            <span
              className="text-xs text-muted-foreground"
              title={
                'Up to ' +
                callLimit +
                ' calls by this agent, including work that has since been reassigned'
              }
            >
              Latest {calls.length}
            </span>
          )}
        </div>
        {!!calls.length && (
          <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
            <span className="flex items-center gap-1">
              <CircleCheck
                aria-hidden
                className="size-3.5 text-emerald-600 dark:text-emerald-400"
              />
              {complete} of {calls.length} completed
            </span>
            {longest > 0 && (
              <span className="flex items-center gap-1">
                <Gauge aria-hidden className="size-3.5" />
                Longest {duration(longest)}
              </span>
            )}
            {!!usage.length && (
              <span className="flex items-center gap-1">
                <Layers3 aria-hidden className="size-3.5" />
                {usage.reduce((sum, count) => sum + count, 0).toLocaleString()} tokens
                {usage.length < calls.length ? ' reported' : ''}
              </span>
            )}
          </div>
        )}
      </div>
      {groups.map(({ title, work, rows }) => (
        <div
          key={rows[0]!.entry.revision + ':' + rows[0]!.entry.index}
          className="grid min-w-0 gap-1 px-3 py-2"
        >
          <a
            className="flex min-w-0 items-start gap-1 text-[13px] font-medium leading-5 hover:text-primary hover:underline"
            href={href('work', work)}
            title={title}
          >
            <span className="line-clamp-2">{title}</span>
            <ArrowUpRight
              aria-hidden
              className="ml-auto mt-0.5 size-3.5 shrink-0 text-muted-foreground"
            />
          </a>
          <div className="divide-y divide-dashed">
            {rows.map(({ entry, ms }) => (
              <Call
                key={entry.revision + ':' + entry.index}
                entry={entry}
                ms={ms}
                longest={longest}
              />
            ))}
          </div>
        </div>
      ))}
      {!calls.length && (
        <p className="px-3 py-4 text-center text-sm text-muted-foreground">
          No recorded calls for this agent.
        </p>
      )}
    </Card>
  )
}
