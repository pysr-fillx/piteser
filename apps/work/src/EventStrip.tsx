import { activityEvents, activityPageSize, activityStage } from '@piteser/core/operations/events'
import type { WorkItem } from '@piteser/core/operations/work'
import { href, stages } from '@piteser/dashboard'
import { cn } from '@piteser/ui'
import { ArrowRight, ArrowUpRight, ListTree } from 'lucide-react'

const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })

export function EventLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
      <span className="mr-auto inline-flex items-center gap-1.5">
        <ListTree aria-hidden className="size-3.5 text-primary" />
        Recent events · up to {activityPageSize} per item
      </span>
      {activityStage.options.map((stage) => {
        const { label, Icon, stripe } = stages[stage]
        return (
          <span key={stage} className="inline-flex items-center gap-1">
            <span aria-hidden className={cn('h-3 w-1 rounded-full', stripe)} />
            <Icon aria-hidden className="size-3.5" />
            {label}
          </span>
        )
      })}
      <span className="inline-flex items-center gap-1">
        Older <ArrowRight aria-hidden className="size-3" /> Newer
      </span>
    </div>
  )
}

// One mark per journal event, in revision order. Keep equal widths so a
// burst of handoffs in the same millisecond remains individually visible.
export function EventStrip({ item }: { item: WorkItem }) {
  const { kind, id, events } = item
  const last = events?.at(-1)
  const latest = last && activityEvents[last.type]
  const active = latest && stages[latest[0]]
  const Icon = active?.Icon ?? ListTree
  return (
    <a
      href={href('activity', { kind, id })}
      aria-label={'Open trace for ' + item.title}
      className="grid min-w-0 gap-1.5 rounded-lg p-2 text-xs hover:bg-muted sm:w-[32%] sm:max-w-80"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span className={cn('grid size-5 shrink-0 place-items-center rounded-md', active?.color)}>
          <Icon aria-hidden className="size-3.5" />
        </span>
        <span className="truncate font-medium">{latest?.[1] ?? 'Open trace'}</span>
        {!!events?.length && (
          <span className="ml-auto rounded bg-secondary px-1.5 text-[11px] text-muted-foreground tabular-nums">
            {events.length}
            <span className="sr-only"> events shown</span>
          </span>
        )}
        <ArrowUpRight aria-hidden className="size-3.5 shrink-0 text-primary" />
      </span>
      {!!events?.length && (
        <span
          className="flex h-3.5 min-w-0 items-stretch gap-0.5"
          role="img"
          aria-label={events.map((e) => activityEvents[e.type][1]).join(', ')}
        >
          {events.map(({ at, type }, i) => {
            const [stage, label] = activityEvents[type]
            return (
              <span
                key={i}
                title={time.format(at) + ' · ' + label}
                className={cn('min-w-0 flex-1 rounded-xs', stages[stage].stripe)}
              />
            )
          })}
        </span>
      )}
    </a>
  )
}
