import { type WorkItem, type WorkSource } from '@piteser/core/operations/work'
import { Card, sourceLabels, SourceIcon } from '@piteser/dashboard'
import {
  Bot,
  ChartPie,
  CheckCheck,
  ChevronsRight,
  CircleAlert,
  Layers,
  UserRound,
} from 'lucide-react'

const colors = ['text-primary', 'text-sky-500', 'text-amber-500', 'text-slate-400'] as const

function Progress({ items }: { items: WorkItem[] }) {
  const closed = items.filter((row) => ['completed', 'cancelled'].includes(row.status)).length
  const active = items.filter((row) => row.status === 'active').length
  const attention = items.filter((row) =>
    ['blocked', 'failed', 'review'].includes(row.status),
  ).length
  const counts = [closed, active, attention, items.length - closed - active - attention]
  const labels = ['Closed', 'In progress', 'Attention', 'Ready']
  let start = 0
  return (
    <section aria-label="Work distribution" className="p-3">
      <h2 className="mb-2.5 flex items-center gap-1.5 font-semibold">
        <ChartPie className="size-4 text-primary" aria-hidden />
        Work mix
      </h2>
      <div className="flex items-center gap-2.5">
        <div className="relative grid size-[78px] shrink-0 place-items-center">
          <svg viewBox="0 0 44 44" className="absolute inset-0 size-full -rotate-90" aria-hidden>
            {counts.map((count, i) => {
              const length = (count / items.length) * 100
              const offset = start
              start += length
              if (!count) return null
              const gap = length === 100 ? 0 : Math.min(1.3, length / 4)
              return (
                <circle
                  key={i}
                  className={colors[i]}
                  cx={22}
                  cy={22}
                  r={18}
                  stroke="currentColor"
                  strokeWidth={5}
                  fill="none"
                  pathLength="100"
                  strokeDasharray={length - gap + ' ' + (100 - length + gap)}
                  strokeDashoffset={-offset}
                />
              )
            })}
          </svg>
          <div className="grid place-items-center leading-tight">
            <strong className="text-lg tabular-nums">{items.length}</strong>
            <span className="text-[11px] text-muted-foreground">items</span>
          </div>
        </div>
        <dl className="grid flex-1 gap-1.5 text-xs">
          {labels.map((label, i) => (
            <div key={label} className="flex items-center justify-between gap-1">
              <dt className="flex items-center gap-1.5">
                <span aria-hidden className={'size-2 rounded-full bg-current ' + colors[i]} />
                {label}
              </dt>
              <dd className="font-semibold tabular-nums">{counts[i]}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  )
}

type Props = {
  items: WorkItem[]
  selectSource: (value: WorkSource) => void
  selectAgent: (value: string) => void
}

export function Insights({ items, selectSource, selectAgent }: Props) {
  const sources = Array.from(Map.groupBy(items, (item) => item.source)).sort(
    (a, b) => b[1].length - a[1].length,
  )
  const agents = Array.from(
    Map.groupBy(
      items
        .filter((row) => !['completed', 'cancelled'].includes(row.status))
        .flatMap((item) => item.agents),
      (person) => person.id,
    ),
  )
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, 6)
  const highest = agents[0]?.[1].length ?? 1
  const awaiting = items.filter((i) => i.status === 'review').length
  const problems = items.filter((i) => i.status === 'failed' || i.status === 'blocked').length
  return (
    <aside className="min-w-0" aria-label="Work insights">
      <Card className="grid divide-y md:grid-cols-3 md:divide-x md:divide-y-0 xl:grid-cols-1 xl:divide-x-0 xl:divide-y">
        <Progress items={items} />
        <section className="p-3">
          <h2 className="mb-2 flex items-center gap-1.5 font-semibold">
            <Layers aria-hidden className="size-4 text-primary" />
            Sources
          </h2>
          {sources.map(([key, group]) => (
            <button
              type="button"
              key={key}
              onClick={() => selectSource(key)}
              aria-label={'Filter by ' + sourceLabels[key]}
              className="flex min-h-8 w-full items-center gap-2 rounded-md px-1 text-xs hover:bg-secondary"
            >
              <SourceIcon source={key} />
              {sourceLabels[key]}
              <span
                className="ml-auto h-1.5 w-16 overflow-hidden rounded-full bg-secondary"
                aria-hidden
              >
                <span
                  className="block h-full rounded-full bg-primary/70"
                  style={{ width: (group.length / items.length) * 100 + '%' }}
                />
              </span>
              <span className="w-4 text-right font-semibold tabular-nums">{group.length}</span>
            </button>
          ))}
        </section>
        <section className="p-3">
          <h2 className="mb-2 flex items-center gap-1.5 font-semibold">
            <Bot aria-hidden className="size-4 text-primary" />
            Open assignments
          </h2>
          {agents.map(([id, list]) => (
            <button
              type="button"
              key={id}
              aria-label={'Filter by ' + list[0]!.name}
              onClick={() => selectAgent(id)}
              className="group grid min-h-10 w-full gap-1 rounded-md px-1 py-1.5 text-xs hover:bg-secondary"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <UserRound aria-hidden className="size-3.5 text-muted-foreground" />
                <span className="truncate">{list[0]!.name}</span>
                <ChevronsRight
                  aria-hidden
                  className="size-3 text-primary opacity-0 group-hover:opacity-100"
                />
                <span className="ml-auto font-semibold tabular-nums">{list.length}</span>
              </span>
              <span aria-hidden className="h-1 overflow-hidden rounded-full bg-secondary">
                <span
                  className="block h-full rounded-full bg-sky-500/80"
                  style={{ width: (list.length / highest) * 100 + '%' }}
                />
              </span>
            </button>
          ))}
          {!agents.length && <p className="text-xs text-muted-foreground">No open assignments</p>}
        </section>
        <section className="flex flex-wrap gap-x-3 gap-y-2 p-3 text-xs md:col-span-3 xl:col-span-1">
          <span className="flex items-center gap-1.5">
            <CheckCheck aria-hidden className="size-4 text-amber-600" />
            {awaiting} for review
          </span>
          <span className="flex items-center gap-1.5">
            <CircleAlert aria-hidden className="size-4 text-destructive" />
            {problems} blocked or failed
          </span>
        </section>
      </Card>
    </aside>
  )
}
