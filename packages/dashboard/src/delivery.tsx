import type { DeliverySummary } from '@piteser/core/operations/work'
import type { DeliveryCounts } from '@piteser/core/operations/delivery'
import { reviewHref } from '@piteser/core/operations/review'
import { cn } from '@piteser/ui'
import {
  ArrowUpRight,
  CheckCheck,
  CircleAlert,
  CircleDashed,
  CircleX,
  Clock3,
  ClipboardCheck,
  MailMinus,
  MessageSquareReply,
  Send,
  type LucideIcon,
} from 'lucide-react'
import { href } from './api.ts'

const names = {
  'slack-thread': 'Slack thread',
  'slack-dm': 'Slack DM',
  'telegram-dm': 'Telegram DM',
}
export const deliveryStates: {
  key: keyof DeliveryCounts
  label: string
  color: string
  Icon: LucideIcon
}[] = [
  {
    key: 'unknown',
    label: 'unconfirmed',
    color: 'text-amber-700 dark:text-amber-300',
    Icon: CircleAlert,
  },
  { key: 'failed', label: 'failed', color: 'text-destructive', Icon: CircleX },
  { key: 'sending', label: 'sending', color: 'text-sky-700 dark:text-sky-300', Icon: Send },
  { key: 'pending', label: 'pending', color: 'text-amber-700 dark:text-amber-300', Icon: Clock3 },
  {
    key: 'sent',
    label: 'confirmed',
    color: 'text-emerald-700 dark:text-emerald-300',
    Icon: CheckCheck,
  },
  { key: 'closed', label: 'closed', color: 'text-muted-foreground', Icon: MailMinus },
  {
    key: 'untracked',
    label: 'without receipt',
    color: 'text-muted-foreground',
    Icon: CircleDashed,
  },
]

export function DeliveryReviewLink({ summary }: { summary: DeliverySummary }) {
  const { check, destination, assessment } = summary
  if (assessment)
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
        <ClipboardCheck aria-hidden className="size-3.5 shrink-0" />
        {assessment.observation === 'found'
          ? 'Owner saw the reply'
          : 'Owner could not find the reply'}
      </span>
    )
  if (!summary.unknown || !check?.revision || destination === 'slack-thread') return null
  return (
    <a
      href={reviewHref({
        kind: 'delivery',
        source: destination === 'slack-dm' ? 'slack' : 'telegram',
        id: check.entry,
        threadId: check.id,
        revision: check.revision,
      })}
      className="inline-flex min-h-7 items-center gap-1 text-xs font-semibold text-primary hover:underline"
    >
      <ClipboardCheck aria-hidden className="size-3.5 shrink-0" />
      Review delivery
    </a>
  )
}

export function Delivery({
  summary,
  compact = false,
}: {
  summary: DeliverySummary
  compact?: boolean
}) {
  const segments = deliveryStates.filter((s) => summary[s.key] > 0)
  const total = segments.reduce((sum, s) => sum + summary[s.key], 0)
  if (!total) return null
  const counts = (
    <span className="flex flex-wrap gap-x-2 gap-y-1 text-xs tabular-nums">
      {segments.map(({ key, label, color, Icon }) => (
        <span className={cn('inline-flex items-center gap-1 font-medium', color)} key={key}>
          <Icon aria-hidden className="size-3.5" />
          {summary[key]} {label}
        </span>
      ))}
    </span>
  )
  if (compact) return counts
  return (
    <div className="min-w-0 space-y-1.5 text-xs">
      <h3 className="flex items-center gap-1.5 text-sm font-medium">
        <MessageSquareReply className="size-4 text-primary" aria-hidden />
        <span className="min-w-0 wrap-anywhere">
          Replies · {names[summary.destination]}
          {summary.channel && ' · ' + summary.channel}
        </span>
      </h3>
      {counts}
      <div className="flex h-1.5 gap-px overflow-hidden rounded-full" aria-hidden>
        {segments.map(({ key, color }) => (
          <span key={key} className={cn('bg-current', color)} style={{ flex: summary[key] }} />
        ))}
      </div>
      {summary.unknown > 0 && (
        <p className="text-muted-foreground">
          Check the destination. The provider might have accepted the reply.
        </p>
      )}
      {summary.check && (
        <a
          href={href('intake', {
            kind: summary.check.kind,
            id: summary.check.id,
            entry: summary.check.entry,
          })}
          className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
        >
          {summary.unknown
            ? 'Check unconfirmed reply'
            : summary.failed
              ? 'Inspect failed reply'
              : 'Inspect reply'}
          <ArrowUpRight aria-hidden className="size-3.5" />
        </a>
      )}
      <DeliveryReviewLink summary={summary} />
      {summary.pending > 0 && (
        <p className="text-muted-foreground">Pending replies have no provider confirmation.</p>
      )}
    </div>
  )
}
