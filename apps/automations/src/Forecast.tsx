import { nextScheduleAt } from '@piteser/core'
import type { AutomationFocus, ScheduleRule } from '@piteser/core/operations/automations'
import { Card } from '@piteser/dashboard'
import { cn } from '@piteser/ui'
import { CalendarDays, Clock3, Globe2 } from 'lucide-react'
import { useMemo } from 'react'

const day = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric' })
const clock = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

// Project real enabled clocks with the scheduler's timezone and DST rules.
// Each column is a viewer-local calendar day, including 23- and 25-hour days.
function upcoming(rules: ScheduleRule[], at: number) {
  const dates = Array.from({ length: 8 }, (_, i) => {
    const value = new Date(at)
    value.setDate(value.getDate() + i)
    return value.setHours(0, 0, 0, 0)
  })
  const days = dates.slice(0, 7)
  const rows = rules.flatMap((rule) => {
    if (!rule.enabled || rule.blocked || !rule.nextAt || rule.trigger.kind !== 'time') return []
    let cells: number[][] | undefined
    try {
      let next = rule.nextAt < at ? nextScheduleAt(rule.trigger, at)! : rule.nextAt
      cells = days.map((_, i) => {
        const cell: number[] = []
        while (next < dates[i + 1]!) {
          cell.push(next)
          next = nextScheduleAt(rule.trigger, next)!
        }
        return cell
      })
    } catch (error) {
      // The browser may lack a zone supported by the scheduling host.
      if (!(error instanceof RangeError)) throw error
    }
    return [{ rule, cells }]
  })
  return { days, rows }
}

export function Forecast({
  rules,
  at,
  inspect,
  active,
}: {
  rules: ScheduleRule[]
  at: number
  inspect: (selection: AutomationFocus) => void
  active: string | undefined
}) {
  const { days, rows } = useMemo(() => upcoming(rules, at), [rules, at])
  if (!rows.length) return null
  const columns =
    'grid grid-cols-[minmax(9rem,1.8fr)_repeat(7,minmax(3rem,1fr))] gap-x-1 items-center'
  return (
    <Card
      role="region"
      aria-label="Upcoming scheduled checks"
      className="min-w-0 overflow-hidden p-3"
    >
      <header className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-1.5 font-semibold">
          <CalendarDays aria-hidden className="size-4 text-primary" />
          Next seven days
        </h2>
        <span className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground">
          <Globe2 aria-hidden className="size-3.5" />
          {clock.resolvedOptions().timeZone}
        </span>
      </header>
      <div className="overflow-x-auto">
        <div className="grid min-w-[34rem] gap-1.5 text-xs">
          <div className={cn(columns, 'text-center text-muted-foreground')}>
            <span className="text-left">Scheduled checks</span>
            {days.map((date) => (
              <time key={date} dateTime={new Date(date).toISOString()}>
                {day.format(date)}
              </time>
            ))}
          </div>
          {rows.map(({ rule, cells }) => (
            <button
              type="button"
              key={rule.id}
              onClick={() => inspect({ kind: 'schedule', id: rule.id })}
              aria-label={'View schedule ' + rule.title}
              className={cn(
                columns,
                'group w-full rounded-lg text-left hover:bg-muted focus-visible:-outline-offset-2',
              )}
            >
              <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
                <Clock3 aria-hidden className="size-3.5 shrink-0 text-primary" />
                <span className="truncate" title={rule.title}>
                  {rule.title}
                </span>
              </span>
              {!cells && (
                <span className="col-span-7 px-1 py-2 text-muted-foreground">
                  Forecast unavailable on this device.
                </span>
              )}
              {cells?.map((cell, index) => (
                <span
                  key={days[index]}
                  className={cn(
                    'grid min-h-8 place-items-center rounded-md tabular-nums',
                    cell.length
                      ? rule.id === active
                        ? 'bg-primary font-medium text-primary-foreground'
                        : 'bg-primary/10 font-medium text-primary group-hover:bg-primary/20'
                      : 'bg-secondary/60 text-muted-foreground',
                  )}
                >
                  {cell.length
                    ? cell.map((value) => (
                        <time key={value} dateTime={new Date(value).toISOString()}>
                          {clock.format(value)}
                        </time>
                      ))
                    : '–'}
                </span>
              ))}
            </button>
          ))}
        </div>
      </div>
    </Card>
  )
}
