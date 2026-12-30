import { formatScheduleTime } from '@piteser/core'
import { automationPageSize, type WorkflowOutcome } from '@piteser/core/operations/automations'
import { Badge, Card, href } from '@piteser/dashboard'
import { Button } from '@piteser/ui'
import {
  Activity,
  Bot,
  ChevronLeft,
  ChevronRight,
  Columns3,
  History,
  Inbox,
  MessagesSquare,
} from 'lucide-react'
import type { ReactNode } from 'react'

export function Time({ at, zone }: { at: number; zone?: string | undefined }) {
  const date = new Date(at)
  return (
    <time dateTime={date.toISOString()} title={date.toISOString()} className="tabular-nums">
      {formatScheduleTime(at, zone, 'en-GB', 'long')}
    </time>
  )
}

export type Page = { offset: number; move: (offset: number) => void }

export function Receipts({
  title,
  total,
  page,
  summary,
  empty,
  children,
}: {
  title: string
  total: number
  page?: Page
  summary?: ReactNode
  empty: string
  children: ReactNode
}) {
  const offset = page?.offset ?? 0
  const end = Math.min(offset + automationPageSize, total)
  return (
    <Card className="min-w-0 divide-y">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold">
          <History aria-hidden className="size-4 text-primary" />
          {title}
        </h3>
        {summary}
        {page && (total > automationPageSize || offset > 0) ? (
          <div className="ml-auto flex items-center gap-1.5 text-xs tabular-nums">
            {offset < total && (
              <span>
                {offset + 1}–{end} of {total}
              </span>
            )}
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Newer receipts"
              disabled={!offset}
              onClick={() => page.move(Math.max(0, offset - automationPageSize))}
            >
              <ChevronLeft />
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Older receipts"
              disabled={end >= total}
              onClick={() => page.move(end)}
            >
              <ChevronRight />
            </Button>
          </div>
        ) : (
          <Badge className="ml-auto tabular-nums">
            {total}
            {page ? ' total' : ' retained'}
          </Badge>
        )}
      </div>
      {offset < total ? (
        <ol className="@container divide-y">{children}</ol>
      ) : (
        <p className="flex items-center gap-2 p-3 text-[13px] text-muted-foreground">
          <Inbox className="size-4 shrink-0" aria-hidden />
          {offset ? 'No older receipts.' : empty}
        </p>
      )}
    </Card>
  )
}

export function Receipt({
  marker,
  children,
  work,
  intake,
}: {
  marker: ReactNode
  children: ReactNode
  work?: { kind: 'discussion' | 'slack' | 'announcement'; id: string } | undefined
  intake?: { kind: 'schedule' | 'slack'; id: string; entry?: string } | undefined
}) {
  return (
    <li className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 px-3 py-2 text-[13px] @xl:grid-cols-[auto_minmax(0,1fr)_auto]">
      <span className="grid size-6 place-items-center rounded-md bg-secondary">{marker}</span>
      <div className="grid min-w-0 gap-0.5">{children}</div>
      <div className="col-start-2 flex flex-wrap items-center gap-2.5 text-xs font-medium text-primary @xl:col-start-3 [&_a]:inline-flex [&_a]:min-h-6 [&_a]:items-center [&_a]:gap-1 [&_a]:hover:underline [&_svg]:size-3.5">
        {intake && (
          <a href={href('intake', intake)}>
            <Inbox aria-hidden /> Intake
          </a>
        )}
        {work && (
          <>
            <a href={href('work', work)}>
              <Columns3 aria-hidden /> Work
            </a>
            <a href={href('activity', work)}>
              <Activity aria-hidden /> Event log
            </a>
          </>
        )}
      </div>
    </li>
  )
}

const deliveries = {
  verified: 'Delivery verified',
  not_found: 'No matching report',
  ambiguous: 'Multiple matches',
  no_access: 'Access denied',
  incomplete: 'Incomplete history',
  unavailable: 'Check unavailable',
}
export function RunStatus({ work, version }: { work: WorkflowOutcome; version: string }) {
  const { assignment, workflowVersion, delivery } = work
  return (
    <>
      <Badge
        tone={
          assignment === 'completed'
            ? 'success'
            : assignment === 'failed'
              ? 'danger'
              : assignment === 'running'
                ? 'info'
                : 'neutral'
        }
        className="capitalize"
      >
        <Bot className="size-3" aria-hidden />
        {assignment ?? 'Unassigned'}
      </Badge>
      {workflowVersion && workflowVersion !== version && <Badge>Earlier version</Badge>}
      {delivery && (
        <Badge tone={delivery.status === 'verified' ? 'success' : 'warning'}>
          <MessagesSquare className="size-3" aria-hidden />
          Slack · {deliveries[delivery.status]} · {delivery.date}
        </Badge>
      )}
    </>
  )
}
