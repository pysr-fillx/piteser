import type { IntakeDetail, IntakeRef } from '@piteser/core/operations/intake'
import { Badge, Card, href } from '@piteser/dashboard'
import { Button, cn } from '@piteser/ui'
import {
  ArrowDown,
  ArrowUp,
  CalendarClock,
  Clock3,
  GitBranch,
  Activity,
  CheckCircle2,
  Workflow,
  PanelsTopLeft,
  MessagesSquare,
  Reply,
  Route,
  SquareTerminal,
  Zap,
} from 'lucide-react'
import { Assignment } from './Assignment.tsx'
import { RawSource } from './RawSource.tsx'
import { Routing } from './Routing.tsx'
import {
  ArrivalStatus,
  SourceMark,
  Time,
  refKey,
  roles,
  roleIcons,
  sameArrival,
  sources,
} from './Source.tsx'

type Props = { detail: IntakeDetail; select: (ref: IntakeRef) => void }

function Conversation({ detail, select }: Props) {
  const { context, item, origin } = detail
  const { start, entries, root, previous, next, total } = context
  const HistoryIcon =
    origin.kind === 'schedule'
      ? CalendarClock
      : origin.kind === 'command'
        ? SquareTerminal
        : MessagesSquare
  const range =
    total > entries.length
      ? start + 1 + '–' + (start + entries.length) + ' of ' + total
      : String(total)
  const note =
    origin.kind === 'slack'
      ? root
        ? 'Retained Slack messages in posting order.'
        : 'The thread starter was not retained. These replies share the same Slack thread ID.'
      : origin.kind === 'thread'
        ? 'Saved replies show model output. Delivery is tracked separately.'
        : origin.kind === 'command'
          ? 'Each command in this conversation created its own task.'
          : 'This schedule retains up to 12 checks.'
  return (
    <Card className="p-3">
      <div className="flex flex-wrap items-center gap-2">
        <HistoryIcon aria-hidden className="size-4 text-primary" />
        <h2 className="text-sm font-semibold">
          {origin.kind === 'schedule'
            ? 'Check history'
            : origin.kind === 'command'
              ? 'Command history'
              : 'Conversation'}
        </h2>
        <Badge className="px-1.5 py-0.5 tabular-nums">{range}</Badge>
        {root && item.role === 'reply' && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto text-xs text-primary"
            onClick={() => select(root)}
          >
            <ArrowUp />
            Thread starter
          </Button>
        )}
      </div>
      <p className="mt-0.5 text-xs leading-4 text-muted-foreground">{note}</p>
      {previous && (
        <Button
          variant="outline"
          size="sm"
          className="mt-2 w-full"
          onClick={() => select(previous)}
        >
          <ArrowUp />
          Earlier
        </Button>
      )}
      <ol className="mt-2">
        {entries.map((entry) => {
          const Icon = roleIcons[entry.role]
          const selected = sameArrival(entry.ref, item.ref)
          return (
            <li
              key={refKey(entry.ref)}
              className="group/point relative min-w-0 pb-1 pl-8 last:pb-0"
            >
              <span
                aria-hidden
                className="absolute top-0 bottom-0 left-3 w-px bg-border group-first/point:top-5 group-last/point:bottom-auto group-last/point:h-5 group-only/point:hidden"
              />
              <span
                aria-hidden
                className={cn(
                  'absolute top-2 left-0 grid size-6 place-items-center rounded-full border bg-card ring-2 ring-card',
                  selected
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'text-muted-foreground',
                )}
              >
                <Icon className="size-3.5" />
              </span>
              <button
                type="button"
                aria-current={selected ? 'true' : undefined}
                className={cn(
                  'block w-full min-w-0 rounded-lg border px-2.5 py-2 text-left [overflow-wrap:anywhere]',
                  selected ? 'border-primary/30 bg-primary/5' : 'border-transparent hover:bg-muted',
                )}
                onClick={() => select(entry.ref)}
              >
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                  <strong className="font-semibold text-foreground">{entry.sender}</strong>
                  <span>{roles[entry.role]}</span>
                  <Time at={entry.postedAt ?? entry.at} />
                  {entry.relation && (
                    <span
                      className={cn(
                        'flex items-center gap-1',
                        entry.relation !== 'other' && 'text-primary',
                      )}
                    >
                      <GitBranch className="size-3" aria-hidden />
                      {entry.relation === 'start'
                        ? 'Work started'
                        : entry.relation === 'continued'
                          ? 'Continued'
                          : 'Separate work'}
                    </span>
                  )}
                  <ArrivalStatus status={entry.status} />
                  {selected && (
                    <span className="ml-auto flex items-center gap-1 font-medium text-primary">
                      <CheckCircle2 aria-hidden className="size-3" />
                      Selected
                    </span>
                  )}
                </span>
                <span className="mt-0.5 block text-[13px] leading-[1.125rem]">{entry.preview}</span>
                {entry.response && (
                  <span className="mt-1 flex gap-1.5 text-xs leading-5 text-muted-foreground">
                    <Reply aria-label="Response" className="mt-1 size-3 shrink-0" />
                    {entry.response}
                  </span>
                )}
              </button>
            </li>
          )
        })}
      </ol>
      {next && (
        <Button variant="outline" size="sm" className="mt-2 w-full" onClick={() => select(next)}>
          <ArrowDown />
          Later
        </Button>
      )}
    </Card>
  )
}

export function Inspector({ detail, select }: Props) {
  const { item, origin, response, reason, message, work, routing } = detail
  const { kind, id } = item.ref
  const RoleIcon = roleIcons[item.role]
  return (
    <div className="min-w-0 space-y-3">
      <Card className="space-y-2.5 p-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <SourceMark source={item.source} />
          <div className="min-w-0 flex-1 basis-32">
            <h2 className="text-sm font-semibold [overflow-wrap:anywhere]">{item.location}</h2>
            <p className="flex items-center gap-1 text-xs text-muted-foreground">
              {sources[item.source].name} · <RoleIcon aria-hidden className="size-3.5" />{' '}
              {roles[item.role]}
            </p>
          </div>
          <ArrivalStatus status={item.status} />
        </div>
        <div className="rounded-lg bg-muted/55 p-2.5 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <strong className="text-sm font-semibold text-foreground">{item.sender}</strong>
            <Time at={item.postedAt ?? item.at} detailed />
            {origin.kind === 'slack' && origin.recovered && <Badge tone="info">Recovered</Badge>}
          </div>
          <p className="mt-1 max-h-72 overflow-auto text-sm leading-5 whitespace-pre-wrap">
            {message || item.preview}
          </p>
          {response && (
            <div className="mt-3 border-l-2 border-primary/45 pl-3">
              <p className="flex items-center gap-1.5 text-xs font-medium text-primary">
                <Reply className="size-3" aria-hidden />
                {origin.kind === 'slack' ? 'Sent reply' : 'Saved response'}
              </p>
              <p className="mt-1 max-h-44 overflow-auto text-sm leading-5 whitespace-pre-wrap">
                {response}
              </p>
            </div>
          )}
        </div>
        {origin.kind === 'slack' && (
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <Clock3 aria-hidden className="size-3.5 shrink-0" />
              Received <Time at={item.at} detailed />
            </span>
            <span className="inline-flex items-center gap-1 [overflow-wrap:anywhere]">
              <GitBranch aria-hidden className="size-3.5 shrink-0" />
              Thread <span className="font-mono">{origin.threadTs}</span>
            </span>
          </div>
        )}
        {origin.kind === 'schedule' && origin.dueAt !== undefined && (
          <p className="text-xs text-muted-foreground">
            Due <Time at={origin.dueAt} detailed />
          </p>
        )}
        <RawSource origin={origin} />
        {routing && <Routing routing={routing} select={select} />}
        {reason && (
          <p className="flex gap-2 text-xs leading-4 [overflow-wrap:anywhere] text-muted-foreground">
            <Route aria-hidden className="size-4 shrink-0 text-primary" />
            {reason}
          </p>
        )}
        <Assignment assignment={detail.assignment} />
        <div className="flex flex-wrap gap-1.5">
          {detail.triggeredBy && (
            <Button variant="outline" size="sm" asChild>
              <a href={href('work', detail.triggeredBy)}>
                <Zap aria-hidden />
                Triggering {detail.triggeredBy.kind === 'task' ? 'task' : 'discussion'}
              </a>
            </Button>
          )}
          {kind === 'schedule' && (
            <Button size="sm" asChild>
              <a href={href('automations', { kind, id })}>
                <Workflow aria-hidden /> Open automation
              </a>
            </Button>
          )}
          {work && (
            <Button size="sm" asChild>
              <a href={href('work', work)}>
                <PanelsTopLeft aria-hidden /> Open work
              </a>
            </Button>
          )}
          {work && (
            <Button variant="outline" size="sm" asChild>
              <a href={href('activity', work)}>
                <Activity aria-hidden /> Trace
              </a>
            </Button>
          )}
        </div>
      </Card>
      <Conversation detail={detail} select={select} />
    </div>
  )
}
