import type { WorkStatus, WorkSource } from '@piteser/core/operations/work'
import { Button, cn } from '@piteser/ui'
import {
  CalendarClock,
  Tag,
  Hash,
  Inbox,
  ListChecks,
  LoaderCircle,
  MessageCircle,
  MessagesSquare,
  Send,
  TriangleAlert,
  Workflow,
  type LucideIcon,
} from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'

export { href, postDomain, useDomain } from './api.ts'
export { replaceSearch } from './navigation.ts'
export { AgentLink } from './agent-link.tsx'
export { RailContent, RailSlot } from './rail.tsx'
export { stages } from './stages.ts'
export { StageFlow } from './stage-flow.tsx'
export { ToolIcon } from './tool-icon.tsx'
export { Delivery, DeliveryReviewLink, deliveryStates } from './delivery.tsx'

// shadcn/ui primitives sharing the existing New York button, Radix panel,
// class merging and theme vocabulary. See packages/ui/shadcn-LICENSE.
export function Card({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="card"
      className={cn('rounded-xl border bg-card text-card-foreground', className)}
      {...props}
    />
  )
}

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      data-slot="input"
      className={cn(
        'h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 disabled:pointer-events-none disabled:opacity-50',
        className,
      )}
      {...props}
    />
  )
}

const badgeStyles = {
  neutral: 'bg-secondary text-secondary-foreground',
  success: 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300',
  warning: 'bg-amber-500/15 text-amber-900 dark:text-amber-300',
  danger: 'bg-red-500/10 text-red-800 dark:text-red-300',
  info: 'bg-blue-500/10 text-blue-800 dark:text-blue-300',
}
export function Badge({
  tone = 'neutral',
  className,
  ...props
}: ComponentProps<'span'> & { tone?: keyof typeof badgeStyles }) {
  return (
    <span
      data-slot="badge"
      className={cn(
        'inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-xs leading-4 font-medium',
        badgeStyles[tone],
        className,
      )}
      {...props}
    />
  )
}

export function EmptyState({
  title,
  description,
  children,
}: {
  title: string
  description?: ReactNode
  children?: ReactNode
}) {
  return (
    <Card className="grid justify-items-center gap-2 px-5 py-12 text-center">
      <Inbox aria-hidden className="mb-1 size-6 text-muted-foreground" />
      <h2 className="font-semibold">{title}</h2>
      {description && <p className="max-w-md text-sm text-muted-foreground">{description}</p>}
      {children}
    </Card>
  )
}

export function QueryState({
  query,
}: {
  query: { error: Error | null; refetch: () => Promise<unknown> }
}) {
  return query.error ? (
    <Card role="alert" className="flex flex-wrap items-center gap-3 p-5">
      <TriangleAlert className="size-5 text-destructive" aria-hidden />
      <span className="flex-1">{query.error.message}</span>
      <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
        Try again
      </Button>
    </Card>
  ) : (
    <div
      role="status"
      className="flex items-center justify-center gap-2 py-16 text-muted-foreground"
    >
      <LoaderCircle className="size-4 animate-spin" aria-hidden /> Loading…
    </div>
  )
}

export const statusLabels = {
  ready: 'Ready',
  active: 'In progress',
  blocked: 'Blocked',
  review: 'Needs review',
  failed: 'Failed',
  completed: 'Completed',
  cancelled: 'Cancelled',
} satisfies Record<WorkStatus, string>

const tones = {
  ready: 'neutral',
  active: 'info',
  blocked: 'warning',
  review: 'warning',
  failed: 'danger',
  completed: 'success',
  cancelled: 'neutral',
} as const

export function WorkBadge({ status }: { status: WorkStatus }) {
  return <Badge tone={tones[status]}>{statusLabels[status]}</Badge>
}

export const sourceLabels = {
  web: 'Web chat',
  telegram: 'Telegram',
  slack: 'Slack',
  board: 'Board',
  task: 'Tasks',
  schedule: 'Schedule',
  workflow: 'Workflow',
  release: 'Production release',
} satisfies Record<WorkSource, string>

const sources: Record<WorkSource, [LucideIcon, string]> = {
  web: [MessageCircle, 'text-teal-700 dark:text-teal-300'],
  slack: [Hash, 'text-violet-600 dark:text-violet-300'],
  telegram: [Send, 'text-sky-600 dark:text-sky-300'],
  board: [MessagesSquare, 'text-indigo-600 dark:text-indigo-300'],
  task: [ListChecks, 'text-primary'],
  schedule: [CalendarClock, 'text-amber-700 dark:text-amber-300'],
  release: [Tag, 'text-emerald-700 dark:text-emerald-300'],
  workflow: [Workflow, 'text-fuchsia-700 dark:text-fuchsia-300'],
}

export function SourceIcon({ source, className }: { source: WorkSource; className?: string }) {
  const [Icon, color] = sources[source]
  return <Icon aria-hidden className={cn('size-3.5 shrink-0', color, className)} />
}
