import { useEffect, useRef, useState } from 'react'
import {
  intakeQuery,
  intakeResult,
  intakeSources,
  type Arrival,
  type IntakeCursor,
  type IntakeRef,
  type IntakeResult,
  type IntakeSource,
} from '@piteser/core/operations/intake'
import {
  Card,
  EmptyState,
  Input,
  QueryState,
  SourceIcon,
  replaceSearch,
  useDomain,
} from '@piteser/dashboard'
import { Button, cn } from '@piteser/ui'
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Inbox,
  Search,
  ShieldCheck,
} from 'lucide-react'
import { Inspector } from './Inspector.tsx'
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

function initialTarget() {
  const params = new URLSearchParams(location.search)
  const result = intakeQuery.safeParse({
    focus: {
      kind: params.get('kind'),
      id: params.get('id'),
      entry: params.get('entry') ?? undefined,
    },
  })
  return result.success && 'focus' in result.data ? result.data.focus : undefined
}

type Feed = Extract<IntakeResult, { view: 'feed' }>

function Arrivals({
  entries,
  active,
  select,
}: {
  entries: Feed['entries']
  active: IntakeRef | undefined
  select: (ref: IntakeRef) => void
}) {
  return (
    <nav
      aria-label="Arrivals"
      className="@container min-w-0 divide-y @min-[720px]/dashboard:max-h-[min(70dvh,58rem)] @min-[720px]/dashboard:overflow-y-auto"
    >
      {entries.map((item) => {
        const selected = sameArrival(item.ref, active)
        const RoleIcon = roleIcons[item.role]
        return (
          <button
            key={refKey(item.ref)}
            type="button"
            aria-current={selected ? 'true' : undefined}
            className={cn(
              'flex w-full min-w-0 items-start gap-2 border-l-2 px-2.5 py-2 text-left focus-visible:-outline-offset-2',
              selected ? 'border-l-primary bg-primary/5' : 'border-l-transparent hover:bg-muted/60',
            )}
            onClick={() => select(item.ref)}
          >
            <SourceMark source={item.source} />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-1.5 @min-[23rem]:flex-nowrap">
                <strong className="max-w-2/5 truncate text-sm font-semibold">{item.sender}</strong>
                <span
                  className="order-last basis-full truncate text-xs text-muted-foreground @min-[23rem]:order-none @min-[23rem]:basis-auto"
                  title={item.location}
                >
                  <span className="@min-[23rem]:sr-only">{sources[item.source].name} · </span>
                  {item.location}
                </span>
                <span className="ml-auto max-w-[55%] shrink-0 truncate text-[11px] text-muted-foreground">
                  <Time at={item.at} />
                </span>
              </span>
              <span className="mt-0.5 line-clamp-2 text-[13px] leading-[1.125rem] [overflow-wrap:anywhere]">
                {item.preview}
              </span>
              <span className="mt-1 flex flex-wrap items-center justify-between gap-x-1 gap-y-0.5 text-xs text-muted-foreground">
                <span
                  className={cn(
                    'inline-flex items-center gap-1',
                    item.role === 'reply' && 'text-blue-700 dark:text-blue-300',
                  )}
                >
                  <RoleIcon aria-hidden className="size-3.5" />
                  {roles[item.role]}
                </span>
                <ArrivalStatus status={item.status} />
              </span>
            </span>
          </button>
        )
      })}
    </nav>
  )
}

export default function Intake() {
  const root = useRef<HTMLDivElement>(null)
  const [desktop, setDesktop] = useState(false)
  useEffect(() => {
    // Only auto-select the first arrival when both panes actually fit.
    const layout = new ResizeObserver(([size]) => {
      if (size) setDesktop(size.contentRect.width >= 720)
    })
    layout.observe(root.current!)
    return () => layout.disconnect()
  }, [])
  const [focus, setFocus] = useState<IntakeRef | undefined>(initialTarget)
  const [source, setSource] = useState<IntakeSource>()
  const [role, setRole] = useState<Arrival['role']>()
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [pages, setPages] = useState<IntakeCursor[]>([])
  const panel = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 200)
    return () => clearTimeout(timer)
  }, [search])
  const query = useDomain('intake', intakeResult, {
    source,
    role,
    search: term,
    after: pages.at(-1),
  })
  const feed = query.data?.view === 'feed' ? query.data : undefined
  const target = focus ?? (desktop && term === search.trim() ? feed?.entries[0]?.ref : undefined)
  const record = useDomain('intake', intakeResult, { focus: target }, { enabled: !!target })
  const detail = record.data?.view === 'source' ? record.data.detail : undefined
  const total = feed ? Object.values(feed.counts).reduce((sum, n) => sum + n, 0) : 0
  const next = feed?.next

  function select(ref?: IntakeRef) {
    setFocus(ref)
    replaceSearch({ kind: ref?.kind, id: ref?.id, entry: ref?.entry })
    if (!ref && desktop) return
    requestAnimationFrame(() => {
      const section = ref ? panel.current : list.current
      if (section && (!desktop || section.getBoundingClientRect().top < 0))
        section.scrollIntoView({ block: 'start' })
    })
  }
  function resetPage() {
    setPages([])
    if (focus) select()
  }
  function clear() {
    resetPage()
    setSearch('')
    setTerm('')
    setSource(undefined)
    setRole(undefined)
  }

  return (
    <div ref={root} className="space-y-3">
      <div
        className={cn(
          'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 @min-[30rem]/dashboard:flex @min-[30rem]/dashboard:flex-wrap',
          focus && '@max-[720px]/dashboard:hidden',
        )}
      >
        <div className="relative min-w-0 flex-1 basis-56">
          <Search className="absolute top-2.5 left-3 size-4 text-muted-foreground" aria-hidden />
          <Input
            aria-label="Search intake"
            type="search"
            maxLength={120}
            placeholder="Search messages, people or IDs"
            value={search}
            className="bg-card pl-9"
            onChange={(event) => {
              resetPage()
              setSearch(event.target.value)
            }}
          />
        </div>
        <select
          aria-label="Arrival type"
          value={role ?? ''}
          className="h-9 max-w-full rounded-lg border bg-card px-2.5 text-sm"
          onChange={(event) => {
            resetPage()
            setRole((event.target.value as Arrival['role']) || undefined)
          }}
        >
          <option value="">All types</option>
          {Object.entries(roles).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        <div
          role="group"
          aria-label="Filter by source"
          className="col-span-full flex flex-wrap gap-1.5"
        >
          {[undefined, ...intakeSources].map((key) => {
            const name = key ? sources[key].name : 'All'
            return (
              <Button
                key={name}
                size="sm"
                variant={source === key ? 'default' : 'outline'}
                className={cn(
                  'grow gap-1.5 rounded-lg text-xs has-[>svg]:px-2 @min-[30rem]/dashboard:grow-0',
                  source !== key && 'bg-card',
                )}
                aria-pressed={source === key}
                onClick={() => {
                  resetPage()
                  setSource(key)
                }}
              >
                {key ? (
                  <SourceIcon
                    source={key}
                    className={cn(
                      source === key && 'text-primary-foreground dark:text-primary-foreground',
                    )}
                  />
                ) : (
                  <Inbox aria-hidden />
                )}
                {name}
                {feed && (
                  <span className="tabular-nums opacity-80">{key ? feed.counts[key] : total}</span>
                )}
              </Button>
            )
          })}
        </div>
      </div>
      <div className="grid min-w-0 items-start gap-3 @min-[720px]/dashboard:grid-cols-[minmax(18rem,0.83fr)_minmax(0,1.3fr)]">
        <div
          ref={list}
          className={cn(
            'min-w-0 scroll-mt-3 space-y-2 @min-[720px]/dashboard:sticky @min-[720px]/dashboard:top-3',
            focus && '@max-[720px]/dashboard:hidden',
            !target && '@min-[720px]/dashboard:col-span-2',
          )}
        >
          {!feed || query.error ? (
            <QueryState query={query} />
          ) : feed.entries.length ? (
            <Card className="overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-1 px-3 py-2.5">
                <h2 className="flex items-center gap-1.5 text-sm font-semibold">
                  <Inbox aria-hidden className="size-4 text-primary" />
                  Arrivals
                </h2>
                <span className="flex items-center gap-1 text-xs text-muted-foreground">
                  <ArrowDownWideNarrow aria-hidden className="size-3.5" />
                  Newest received first
                </span>
              </div>
              <div className="flex h-1" aria-hidden>
                {intakeSources.map((key) => (
                  <span
                    key={key}
                    title={sources[key].name + ' · ' + feed.counts[key]}
                    className={cn(sources[key].bar, source && source !== key && 'opacity-20')}
                    style={{ flexGrow: feed.counts[key] }}
                  />
                ))}
              </div>
              <Arrivals
                entries={feed.entries}
                active={detail?.item.ref ?? target}
                select={select}
              />
              {(pages.length > 0 || next) && (
                <div className="flex items-center justify-between gap-1 border-t p-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!pages.length}
                    onClick={() => {
                      select()
                      setPages(pages.slice(0, -1))
                    }}
                  >
                    <ChevronLeft />
                    Newer
                  </Button>
                  <span className="text-xs text-muted-foreground">Page {pages.length + 1}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!next}
                    onClick={() => {
                      if (next) {
                        select()
                        setPages([...pages, next])
                      }
                    }}
                  >
                    Older
                    <ChevronRight />
                  </Button>
                </div>
              )}
            </Card>
          ) : search || source || role || pages.length ? (
            <EmptyState
              title="No matching arrivals"
              description="Try a different message or source."
            >
              <Button variant="outline" size="sm" onClick={clear}>
                Clear filters
              </Button>
            </EmptyState>
          ) : (
            <EmptyState
              title="No arrivals yet"
              description="Saved Slack mentions, owner DMs, web chat prompts and schedule checks will appear here."
            />
          )}
          {feed && feed.entries.length > 0 && (
            <p className="flex gap-1.5 px-1 text-xs leading-4 text-muted-foreground">
              <ShieldCheck aria-hidden className="size-3.5 shrink-0" />
              Retained messages and schedule checks only. Personal Telegram rooms stay separate.
            </p>
          )}
        </div>
        {target && (
          <section
            ref={panel}
            aria-label="Selected arrival"
            className="min-w-0 scroll-mt-4 space-y-3"
          >
            <Button
              variant="outline"
              size="sm"
              className="@min-[720px]/dashboard:hidden"
              onClick={() => select()}
            >
              <ArrowLeft />
              Back to arrivals
            </Button>
            {record.error || detail === undefined ? (
              <QueryState query={record} />
            ) : detail ? (
              <Inspector key={refKey(detail.item.ref)} detail={detail} select={select} />
            ) : (
              <EmptyState
                title="Source unavailable"
                description="This arrival is no longer retained or accessible."
              >
                <Button variant="outline" size="sm" onClick={() => select()}>
                  Return to arrivals
                </Button>
              </EmptyState>
            )}
          </section>
        )}
      </div>
    </div>
  )
}
