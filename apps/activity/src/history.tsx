import type { ModelCall } from '@piteser/core'
import {
  activityEvents,
  type ActivityEntry,
  type ActivityResult,
  type ActivitySelection,
} from '@piteser/core/operations/activity'
import { routingLabel } from '@piteser/core/operations/classification'
import { Badge, Card, href, sourceLabels, SourceIcon, stages } from '@piteser/dashboard'
import { cn } from '@piteser/ui'
import {
  ArrowUpRight,
  Bot,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  CircleX,
  Inbox,
  Layers,
  ListTree,
  Timer,
  Workflow,
} from 'lucide-react'

export const workLabels = {
  thread: 'Chat',
  slack: 'Request',
  discussion: 'Discussion',
  question: 'Brief',
  task: 'Task',
  announcement: 'X announcement',
}

export function intakeLink({ kind, id, entry }: NonNullable<ActivityEntry['intake']>) {
  return href('intake', { kind, id, ...(entry ? { entry } : {}) })
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'long' })
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' })
function duration(ms?: number) {
  if (ms === undefined || ms < 0) return '—'
  if (ms < 1000) return ms + ' ms'
  if (ms < 60000) return +(ms / 1000).toFixed(2) + ' s'
  return Math.floor(ms / 60000) + ' min ' + Math.floor((ms / 1000) % 60) + ' s'
}

type EventType = ActivityEntry['type']
function replyOutcome(type: EventType) {
  if (type === 'slack.reply_sent' || type === 'delivery.sent') return 'sent'
  if (type === 'slack.delivery_unknown' || type === 'delivery.unknown') return 'unknown'
  if (type === 'slack.reply_failed' || type === 'delivery.failed') return 'failed'
}

// Count a transport result once. Claims, owner checks and completed model
// calls provide no evidence that a provider accepted a reply.
function ReplyTotals({ entries }: { entries: ActivityEntry[] }) {
  const results = Map.groupBy(entries, (entry) => replyOutcome(entry.type))
  const sent = results.get('sent')?.length ?? 0
  const unknown = results.get('unknown')?.length ?? 0
  const failed = results.get('failed')?.length ?? 0
  return (
    <>
      {sent > 0 && (
        <Badge tone="success">
          <CheckCheck aria-hidden className="size-3.5" />
          {sent} confirmed
        </Badge>
      )}
      {unknown > 0 && (
        <Badge tone="warning">
          <CircleAlert aria-hidden className="size-3.5" />
          {unknown} unconfirmed
        </Badge>
      )}
      {failed > 0 && (
        <Badge tone="danger">
          <CircleX aria-hidden className="size-3.5" />
          {failed} failed {failed === 1 ? 'reply' : 'replies'}
        </Badge>
      )}
    </>
  )
}

export function Overview({ data }: { data: ActivityResult }) {
  const { runs, failed, meanMs, finished, calls, metered, tokens } = data.summary
  if (!runs && !calls) {
    const count = data.entries.length
    const failures = data.entries.filter(
      ({ type }) => type.endsWith('failed') && !replyOutcome(type),
    ).length
    return (
      <section
        aria-label="Activity on this page"
        className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
      >
        <span>
          {count} {count === 1 ? 'event' : 'events'} on this page
        </span>
        <ReplyTotals entries={data.entries} />
        {failures > 0 && (
          <Badge tone="danger">
            {failures} failed {failures === 1 ? 'event' : 'events'}
          </Badge>
        )}
      </section>
    )
  }
  const routing = data.entries.flatMap((entry) =>
    entry.classification ? [entry.classification] : [],
  )
  const fallbacks = routing.filter((call) => call.status === 'failed').length
  const stats = [
    { label: 'Events', value: data.entries.length, detail: 'On this page', Icon: ListTree },
    runs
      ? { label: 'Runs', value: runs, detail: failed + ' failed', Icon: Workflow }
      : { label: 'Routing calls', value: routing.length, detail: fallbacks + ' failed', Icon: Bot },
    runs
      ? {
          label: 'Mean run time',
          value: duration(meanMs),
          detail: finished + ' timed ' + (finished === 1 ? 'run' : 'runs'),
          Icon: Timer,
        }
      : { label: 'Runs', value: runs, detail: 'Routing counts separately', Icon: Workflow },
    {
      label: 'Reported tokens',
      value: metered ? tokens.toLocaleString() : '—',
      detail: metered + ' of ' + calls + ' calls metered',
      Icon: Layers,
    },
  ]
  return (
    <section aria-label="Activity on this page" className="@container space-y-2">
      <dl className="grid grid-cols-2 gap-2 @min-[44rem]:grid-cols-4">
        {stats.map(({ label, value, detail, Icon }) => (
          <Card
            key={label}
            className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2"
          >
            <dt className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <Icon className="size-4 shrink-0 text-primary" aria-hidden />
              {label}
            </dt>
            <dd className="ml-auto text-lg font-semibold tracking-tight tabular-nums">{value}</dd>
            <dd className="basis-full text-xs text-muted-foreground">{detail}</dd>
          </Card>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span className="mr-auto">
          Counts reflect this page. Calls and runs use their start event.
        </span>
        {!!runs && !!routing.length && (
          <Badge tone={fallbacks ? 'danger' : 'neutral'}>
            {routing.length} routing {routing.length === 1 ? 'call' : 'calls'} · {fallbacks} failed
          </Badge>
        )}
        <ReplyTotals entries={data.entries} />
      </div>
    </section>
  )
}

const tones = {
  running: 'info',
  completed: 'success',
  failed: 'danger',
  cancelled: 'neutral',
  interrupted: 'warning',
} as const

function evidenceSummary(evidence: ModelCall['evidence']) {
  const { files, tasks, memories, history, project, projectBrief, patch, slack } = evidence
  return [
    'Files ' + files,
    'Tasks ' + tasks,
    'Memories ' + memories,
    'History ' + history,
    project && 'Project context',
    projectBrief && 'Project brief',
    patch && 'Patch request',
    slack && 'Slack check ' + slack.replaceAll('_', ' '),
  ]
    .filter(Boolean)
    .join(' · ')
}

type Run = NonNullable<ActivityEntry['run']>

function Timing({ run, start, end }: { run: Run; start: number; end: number }) {
  if (!run.finishedAt || start < run.startedAt || end > run.finishedAt || end <= start) return null
  const total = run.finishedAt - run.startedAt
  const offset = start - run.startedAt
  const label = 'Started ' + duration(offset) + ' into a ' + duration(total) + ' run'
  return (
    <div
      className="h-1.5 overflow-hidden rounded-full bg-muted"
      role="img"
      aria-label={label}
      title={label}
    >
      <div
        className="h-full min-w-px rounded-full bg-primary"
        style={{
          marginLeft: (offset / total) * 100 + '%',
          width: ((end - start) / total) * 100 + '%',
        }}
      />
    </div>
  )
}

function Calls({
  run,
  calls,
  selected,
}: {
  run?: Run
  calls: ModelCall[]
  selected: ActivitySelection | null
}) {
  return (
    <details className="group mt-2 text-xs">
      <summary className="flex w-fit list-none items-center gap-1 font-medium text-primary">
        <ChevronRight aria-hidden className="size-4 group-open:rotate-90" />
        {calls.length} model {calls.length === 1 ? 'call' : 'calls'} · Evidence and timing
      </summary>
      <ol className="mt-2 divide-y rounded-lg border bg-background px-3">
        {calls.map(
          ({ provider, model, status, botId, usage, evidence, startedAt, finishedAt }, index) => (
            <li key={index} className="space-y-1.5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <a
                  className="font-medium text-primary hover:underline"
                  href={href('tools', { id: provider })}
                >
                  {provider} / {model}
                </a>
                {botId && (
                  <a
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                    href={href('agents', { id: botId })}
                  >
                    <Bot aria-hidden className="size-3.5" />
                    {selected?.agents.find((agent) => agent.id === botId)?.name ?? botId}
                  </a>
                )}
                <Badge tone={tones[status]}>{status}</Badge>
              </div>
              <p className="tabular-nums">
                {clock.format(startedAt)}
                {finishedAt !== undefined && ' · ' + duration(finishedAt - startedAt)}
                {' · '}
                {usage
                  ? usage.total.toLocaleString() +
                    ' tokens (' +
                    usage.input.toLocaleString() +
                    ' in, ' +
                    usage.output.toLocaleString() +
                    ' out)'
                  : 'Usage unreported'}
              </p>
              {run && finishedAt !== undefined && (
                <Timing run={run} start={startedAt} end={finishedAt} />
              )}
              <p className="text-muted-foreground">{evidenceSummary(evidence)}</p>
            </li>
          ),
        )}
      </ol>
    </details>
  )
}

function Event({ entry, selected }: { entry: ActivityEntry; selected: ActivitySelection | null }) {
  const { at, revision, type, work, source, action, service, run, classification } = entry
  const [stage, title] = activityEvents[type]
  const { label, Icon, color } = stages[stage]
  const outcome = replyOutcome(type)
  const span = run ?? classification
  const failed = type.endsWith('failed') || span?.status === 'failed'
  return (
    <div className="flex gap-2.5 px-3 py-2">
      <span className={cn('grid size-7 shrink-0 place-items-center rounded-lg', color)}>
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="@container min-w-0 flex-1">
        <div className="grid min-h-7 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 @min-[45rem]:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={cn('font-medium', failed && 'text-destructive')}>{title}</span>
            {action && <Badge className="capitalize">{action}</Badge>}
            {entry.observation && (
              <Badge>
                {entry.observation === 'found'
                  ? 'Owner saw the reply'
                  : 'Owner could not find the reply'}
              </Badge>
            )}
            {service && (
              <a
                className="text-xs font-medium text-primary hover:underline"
                href={href('tools', { id: service })}
              >
                {service}
              </a>
            )}
            {outcome === 'unknown' && (
              <Badge tone="warning">
                <CircleAlert aria-hidden className="size-3.5" />
                Check {sourceLabels[source]}
              </Badge>
            )}
            {outcome === 'sent' && (
              <Badge tone="success">
                <CheckCheck aria-hidden className="size-3.5" />
                Sent
              </Badge>
            )}
            {outcome === 'failed' && (
              <Badge tone="danger">
                <CircleX aria-hidden className="size-3.5" />
                Failed
              </Badge>
            )}
            {run && <Badge tone={tones[run.status]}>Run {run.status}</Badge>}
            {classification && (
              <Badge tone={tones[classification.status]}>
                {routingLabel(classification.routing)}
              </Badge>
            )}
            {span?.finishedAt !== undefined && (
              <span className="text-xs text-muted-foreground tabular-nums">
                {duration(span.finishedAt - span.startedAt)}
              </span>
            )}
          </div>
          <time
            className="ml-auto text-xs whitespace-nowrap text-muted-foreground tabular-nums @min-[45rem]:order-last"
            dateTime={new Date(at).toISOString()}
          >
            {clock.format(at)}
          </time>
          <div className="col-span-full flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground @min-[45rem]:col-span-1">
            <span className="inline-flex items-center gap-1.5">
              <SourceIcon source={source} />
              {label} · {sourceLabels[source]} · #{revision}
            </span>
            {!selected && (
              <a
                className="inline-flex items-center gap-1 text-primary hover:underline"
                href={href('activity', work)}
                title={work.id}
              >
                {workLabels[work.kind]}{' '}
                <code>{work.id.length > 12 ? '…' + work.id.slice(-8) : work.id}</code>
                <ArrowUpRight className="size-3.5" aria-hidden />
              </a>
            )}
            {entry.intake && (
              <a
                className="inline-flex items-center gap-1 text-primary hover:underline"
                href={intakeLink(entry.intake)}
              >
                <Inbox className="size-3.5" aria-hidden />{' '}
                {entry.intake.kind === 'schedule' ? 'Trigger' : 'Source message'}
              </a>
            )}
          </div>
        </div>
        {run && run.calls.length > 0 && <Calls run={run} calls={run.calls} selected={selected} />}
        {classification && <Calls calls={[classification]} selected={selected} />}
      </div>
    </div>
  )
}

export function EventHistory({ entries, selected }: Pick<ActivityResult, 'entries' | 'selected'>) {
  return (
    <section aria-label="Event history">
      <Card className="overflow-hidden">
        <ol className="divide-y">
          {entries.map((entry, index) => {
            const previous = entries[index - 1]
            const date = day.format(entry.at)
            return (
              <li key={entry.revision}>
                {(!previous || date !== day.format(previous.at)) && (
                  <h3 className="bg-secondary/60 px-3 py-2 text-xs font-semibold text-muted-foreground sm:px-5">
                    {date}
                  </h3>
                )}
                <Event entry={entry} selected={selected} />
              </li>
            )
          })}
        </ol>
      </Card>
    </section>
  )
}
