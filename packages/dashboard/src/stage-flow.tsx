import {
  activityEvents,
  activityStage,
  type ActivityStage,
  type ActivityType,
} from '@piteser/core/operations/events'
import { cn } from '@piteser/ui'
import { stages } from './stages.ts'

type Navigation =
  | { inspect: (stage: ActivityStage) => void; link?: never }
  | { link: (stage: ActivityStage) => string; inspect?: never }

// Count the same slice as the neighboring event history. These are journal
// events, not the number of successful actions or a lifetime total.
export function StageFlow({
  entries,
  inspect,
  link,
}: { entries: { type: ActivityType }[] } & Navigation) {
  if (!entries.length) return null
  const byStage = Map.groupBy(entries, (e) => activityEvents[e.type][0])
  return (
    <div
      role="group"
      aria-label={link ? 'Recent events by stage' : 'Events by stage on this page'}
      className={cn(
        'grid min-w-0 grid-cols-2 gap-1.5',
        !link && 'basis-full sm:grid-cols-4 lg:flex-1',
      )}
    >
      {activityStage.options.map((key) => {
        const { label, color, Icon } = stages[key]
        const count = byStage.get(key)?.length ?? 0
        const className =
          'relative flex min-h-9 min-w-0 items-center gap-1.5 overflow-hidden rounded-lg border bg-card px-2 py-1.5 text-xs hover:border-primary'
        const content = (
          <>
            <span className={cn('grid size-5 shrink-0 place-items-center rounded', color)}>
              <Icon aria-hidden className="size-3.5" />
            </span>
            <span className="truncate">{label}</span>
            <span className="ml-auto font-semibold tabular-nums">{count}</span>
            <span aria-hidden className={cn('absolute inset-x-0 bottom-0 h-0.5', color)}>
              <span
                className="block h-full bg-current"
                style={{ width: (count / entries.length) * 100 + '%' }}
              />
            </span>
          </>
        )
        return link ? (
          <a
            key={key}
            className={className}
            href={link(key)}
            aria-label={label + ' events · ' + count + ' recent'}
          >
            {content}
          </a>
        ) : (
          <button key={key} className={className} onClick={() => inspect(key)}>
            {content}
          </button>
        )
      })}
    </div>
  )
}
