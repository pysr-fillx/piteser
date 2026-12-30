import { useMutation } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { ArrowUpRight, Bot, ChevronRight, CircleAlert, Search, UsersRound } from 'lucide-react'
import { type CheckId, type Tool, toolsResult, toolStatus } from '@piteser/core/operations/tools'
import {
  Card,
  EmptyState,
  href,
  Input,
  postDomain,
  QueryState,
  replaceSearch,
  ToolIcon,
  useDomain,
} from '@piteser/dashboard'
import { Button, cn } from '@piteser/ui'
import { Activity, Health, StatusBadge } from './health.tsx'

const categories = {
  channel: 'Messaging',
  search: 'Connected apps',
  provider: 'Model providers',
  project: 'Project tools',
  workspace: 'Workspace',
} satisfies Record<Tool['category'], string>
const filters = ['All', 'Enabled', 'Needs a check', 'Check issues', 'Disabled'] as const
type Filter = (typeof filters)[number]
function matches(tool: Tool, filter: Filter, now: number) {
  const status = toolStatus(tool, now)
  switch (filter) {
    case 'All':
      return true
    case 'Enabled':
      return tool.available
    case 'Disabled':
      return !tool.available
    case 'Needs a check':
      return status === 'unchecked' || status === 'stale'
    case 'Check issues':
      return ['failed', 'timeout', 'partial', 'unauthorized', 'forbidden', 'rate-limited'].includes(
        status,
      )
  }
}

export default function Tools() {
  const query = useDomain('tools', toolsResult, {})
  const check = useMutation({
    mutationFn: (id: CheckId) => postDomain('tools', toolsResult, { check: id }),
    networkMode: 'always',
    retry: false,
    onSuccess: async () => {
      await query.refetch()
    },
  })
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [filter, setFilter] = useState<Filter>('All')
  const [selected, setSelected] = useState(
    () => new URLSearchParams(location.search).get('id') ?? '',
  )
  const [agent, setAgent] = useState(() => new URLSearchParams(location.search).get('agent') ?? '')
  const [clock, setClock] = useState(Date.now)
  const hasHistory = query.data?.tools.some((tool) => tool.check?.recent.length)
  useEffect(() => {
    if (!hasHistory) return
    const timer = setInterval(() => setClock(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [hasHistory])
  if (!query.data) return <QueryState query={query} />
  const { tools, observedAt } = query.data
  const now = observedAt + Math.max(0, clock - query.dataUpdatedAt)
  const needle = search.trim().toLowerCase()
  const pool = tools.filter(
    (tool) =>
      (!category || tool.category === category) &&
      (!agent || tool.agents.some((bot) => bot.id === agent)) &&
      [tool.id, tool.label, tool.mode, ...tool.agents.map((bot) => bot.name)].some((key) =>
        key.toLowerCase().includes(needle),
      ),
  )
  const grouped = Object.entries(categories)
    .map(([key, label]) => ({
      key,
      label,
      rows: pool.filter((tool) => tool.category === key && matches(tool, filter, now)),
    }))
    .filter(({ rows }) => rows.length)
  const visible = grouped.flatMap(({ rows }) => rows)
  const active =
    visible.find((tool) => tool.id === selected) ??
    visible.find((tool) => tool.check) ??
    visible.find((tool) => tool.available) ??
    visible[0]
  const inspectedAgent = tools.flatMap((tool) => tool.agents).find((bot) => bot.id === agent)
  function reset() {
    setSelected('')
    setAgent('')
    setSearch('')
    setCategory('')
    setFilter('All')
    replaceSearch({})
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 flex-[1_1_10rem]">
          <Search
            className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="search"
            className="bg-card pl-9"
            aria-label="Search tools or agents"
            placeholder="Search tools or agents"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <select
          aria-label="Tool category"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="h-9 min-w-0 flex-auto rounded-lg border border-input bg-card px-2 text-sm @min-[30rem]/dashboard:flex-none"
        >
          <option value="">All categories</option>
          {Object.entries(categories).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        {agent && (
          <Button
            size="sm"
            variant="outline"
            className="h-auto max-w-full wrap-anywhere whitespace-normal"
            onClick={() => {
              setAgent('')
              replaceSearch({ id: selected })
            }}
          >
            Clear agent · {inspectedAgent?.name ?? 'Unknown'}
          </Button>
        )}
        <div role="group" aria-label="Filter tools by status" className="flex flex-wrap gap-1.5">
          {filters.map((value) => {
            const count = pool.filter((tool) => matches(tool, value, now)).length
            return (
              <Button
                key={value}
                size="sm"
                className="gap-1.5 px-2.5 text-xs"
                variant={filter === value ? 'default' : 'outline'}
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
              >
                {value === 'Check issues' && count > 0 && (
                  <CircleAlert
                    className={cn('size-3.5', filter !== value && 'text-destructive')}
                    aria-hidden
                  />
                )}
                {value}
                <span
                  className={cn(
                    'min-w-4 rounded px-1 tabular-nums',
                    filter === value
                      ? 'bg-primary-foreground/15'
                      : 'bg-secondary text-muted-foreground',
                  )}
                >
                  {count}
                </span>
              </Button>
            )
          })}
        </div>
      </div>
      {selected && !tools.some((tool) => tool.id === selected) && (
        <p role="status" className="text-sm text-muted-foreground">
          That tool is no longer in this installation. Showing matching tools.
        </p>
      )}
      {!active ? (
        <EmptyState
          title="No matching tools"
          description="Try another category or remove a filter."
        >
          <Button size="sm" variant="outline" onClick={reset}>
            Reset filters
          </Button>
        </EmptyState>
      ) : (
        <div className="grid min-w-0 items-start gap-3 @min-[56rem]/dashboard:grid-cols-[minmax(19rem,2fr)_minmax(0,3fr)]">
          <section aria-label="Tool inventory" className="@container min-w-0">
            <Card className="max-h-64 divide-y overflow-y-auto @min-[56rem]/dashboard:max-h-[max(26rem,calc(100dvh-11rem))]">
              {grouped.map(({ key, label, rows }) => (
                <div key={key} className="divide-y">
                  <h2 className="sticky top-0 z-10 flex items-center gap-1.5 bg-secondary px-3 py-1 text-xs font-medium text-muted-foreground">
                    {label}
                    <span className="text-[11px] tabular-nums">{rows.length}</span>
                  </h2>
                  {rows.map((tool) => (
                    <button
                      key={tool.id}
                      type="button"
                      aria-label={'Inspect ' + tool.label}
                      aria-pressed={active.id === tool.id}
                      aria-controls="tool-detail"
                      className={cn(
                        'flex min-h-11 w-full scroll-mt-7 items-center gap-2 px-2.5 py-1.5 text-left hover:bg-accent focus-visible:outline-offset-[-3px] @min-[56rem]/dashboard:min-h-10',
                        active.id === tool.id && 'bg-primary/5 shadow-[inset_3px_0_var(--brand)]',
                      )}
                      onClick={(event) => {
                        setSelected(tool.id)
                        replaceSearch({ id: tool.id, agent })
                        const detail = document.getElementById('tool-detail')
                        if (
                          detail &&
                          detail.getBoundingClientRect().top >=
                            event.currentTarget.getBoundingClientRect().bottom
                        )
                          detail.scrollIntoView({ block: 'start' })
                      }}
                    >
                      <ToolIcon id={tool.id} />
                      <span className="min-w-0 flex-1 text-sm font-medium">{tool.label}</span>
                      <span
                        className="hidden max-w-[30%] truncate text-xs text-muted-foreground @min-[28rem]:block"
                        title={tool.mode}
                      >
                        {tool.mode}
                      </span>
                      <StatusBadge status={toolStatus(tool, now)} />
                      <ChevronRight
                        className="hidden size-3.5 shrink-0 text-muted-foreground @min-[22rem]:block"
                        aria-hidden
                      />
                    </button>
                  ))}
                </div>
              ))}
            </Card>
          </section>
          <Card
            role="region"
            aria-label="Tool details"
            id="tool-detail"
            className="min-w-0 scroll-mt-2 divide-y [&>div]:space-y-2 [&>div]:px-3 [&>div]:py-3 @min-[30rem]/dashboard:[&>div]:px-4"
          >
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <ToolIcon id={active.id} large />
                <div className="min-w-0 flex-1">
                  <h2 className="text-base font-semibold tracking-tight">{active.label}</h2>
                  <p className="text-xs text-muted-foreground">
                    {categories[active.category]} · {active.mode}
                  </p>
                </div>
                <StatusBadge status={toolStatus(active, now)} />
              </div>
              <p className="text-sm leading-5">{active.detail}</p>
            </div>
            <div>
              <Health
                tool={active}
                now={now}
                busy={check.isPending ? check.variables : undefined}
                onCheck={(id) => {
                  // Keep this result visible even when the check changes its status.
                  if (filter === 'Needs a check' || filter === 'Check issues') setFilter('All')
                  setSelected(id)
                  replaceSearch({ id, agent })
                  check.mutate(id)
                }}
              />
              {check.isError && check.variables === active.id && (
                <p role="alert" className="text-sm text-destructive">
                  The check could not be completed. Refresh the inventory before trying again.
                </p>
              )}
            </div>
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                <UsersRound className="size-4 text-primary" aria-hidden />
                {active.category === 'provider'
                  ? 'Agents with matching defaults'
                  : 'Agents with access'}
                <span className="rounded bg-secondary px-1.5 text-xs font-medium text-muted-foreground tabular-nums">
                  {active.agents.length}
                </span>
              </h3>
              {active.agents.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {active.agents.map((bot) => (
                    <Button
                      variant="outline"
                      size="sm"
                      asChild
                      key={bot.id}
                      className="h-auto max-w-full gap-1.5 py-1.5 text-xs whitespace-normal"
                    >
                      <a href={href('agents', { id: bot.id })}>
                        <Bot className="size-3.5 text-primary" aria-hidden />
                        <span className="min-w-0 wrap-anywhere">{bot.name}</span>
                        <ArrowUpRight aria-hidden className="text-muted-foreground" />
                      </a>
                    </Button>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No matching agents.</p>
              )}
            </div>
            {active.activity && (
              <div>
                <Activity activity={active.activity} />
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  )
}
