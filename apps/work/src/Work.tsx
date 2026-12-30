import { id } from '@piteser/core'
import {
  matchesWork,
  workBoard,
  workPageSize,
  workRef,
  workResult,
  workSource,
  workStatus,
  type WorkQuery,
  type WorkRef,
} from '@piteser/core/operations/work'
import {
  EmptyState,
  Input,
  QueryState,
  replaceSearch,
  RailContent,
  useDomain,
  statusLabels,
  sourceLabels,
} from '@piteser/dashboard'
import { Button, Panel } from '@piteser/ui'
import {
  ChevronLeft,
  ChevronRight,
  Columns3,
  ListTree,
  LockKeyhole,
  MessageSquareReply,
  MessagesSquare,
  Search,
  X,
} from 'lucide-react'
import { Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Insights } from './Insights.tsx'
import { Kanban, Timeline, WorkDetail } from './items.tsx'
import { Replies } from './Replies.tsx'

const selectClass = 'h-9 min-w-0 rounded-lg border border-input bg-background px-2 text-sm'

const views = [
  ['kanban', 'Kanban', Columns3],
  ['board', 'Board', MessagesSquare],
  ['timeline', 'Timeline', ListTree],
] as const
export type WorkView = (typeof views)[number][0]
export type WorkProps = {
  view: WorkView
  changeView: (view: WorkView) => void
  board: ReactNode
}

export default function Work({ view, changeView, board: discussions }: WorkProps) {
  const params = new URLSearchParams(location.search)
  const timeline = view === 'timeline'
  const onBoard = view === 'board'
  const [selection, setSelection] = useState<WorkRef | undefined>(() =>
    onBoard
      ? undefined
      : workRef.safeParse({ kind: params.get('kind'), id: params.get('id') }).data,
  )
  const [search, setSearch] = useState('')
  const [input, setInput] = useState<WorkQuery>(() => ({
    agent: id.safeParse(params.get('agent')).data,
    status: workStatus.safeParse(params.get('status')).data,
    source: workSource.safeParse(params.get('source')).data,
  }))
  // Keep filters and the current work reference shareable. Search can contain
  // message text, so never include it in the URL.
  useLayoutEffect(() => {
    replaceSearch({
      view: view === 'kanban' ? undefined : view,
      kind: selection?.kind,
      id: selection?.id,
      agent: input.agent,
      source: input.source,
      status: input.status,
    })
  }, [view, selection, input.agent, input.source, input.status])
  useEffect(() => {
    if ((input.search ?? '') === search.trim()) return
    const timer = setTimeout(
      () =>
        setInput((last) => ({
          ...last,
          search: search.trim() || undefined,
          offset: 0,
          replyOffset: 0,
        })),
      200,
    )
    return () => clearTimeout(timer)
  }, [search, input.search])

  const query = useDomain(
    'work',
    workResult,
    {
      ...input,
      replyOffset: timeline ? undefined : (input.replyOffset ?? 0),
      timeline,
    },
    { enabled: !onBoard },
  )
  const { data } = query
  const pagingReplies = useRef(false)
  const replies = {
    page: data?.replies,
    changePage(replyOffset: number) {
      pagingReplies.current = true
      setInput({ ...input, replyOffset })
    },
  }
  useEffect(() => {
    if (!pagingReplies.current || !data) return
    pagingReplies.current = false
    document.getElementById('outgoing-replies')?.scrollIntoView({ block: 'nearest' })
  }, [data])
  function filter(next: WorkQuery) {
    setInput({ ...input, ...next, offset: 0, replyOffset: 0 })
  }
  const offset = input.offset ?? 0
  const picked = selection && data?.items.find((item) => matchesWork(item, selection))
  // Kanban omits event data. Request it just for the open drawer. Timeline
  // already has it unless the link points outside the current page.
  const lookup = useDomain(
    'work',
    workResult,
    { lookup: selection, timeline: true },
    { enabled: !onBoard && !!selection && !picked?.events && !!data },
  )
  const inspected = lookup.data?.items[0]
  const preferPage = picked?.events || (picked && lookup.data?.revision !== data?.revision)
  const selected = preferPage ? picked : (inspected ?? picked)
  function open({ kind, id }: WorkRef) {
    setSelection({ kind, id })
  }
  const filtered = input.source || input.status || input.agent || search
  function reset() {
    setInput({})
    setSearch('')
  }
  const visible = data?.items.length ?? 0
  const board = workBoard(data?.items ?? [])
  const switcher = (
    <div
      role="group"
      aria-label="Work views"
      className="inline-flex max-w-full gap-1 rounded-[10px] bg-secondary p-1 @max-[26rem]/dashboard:flex-1 [&_button[aria-pressed=true]]:bg-card [&_button[aria-pressed=true]]:text-primary [&_button[aria-pressed=true]]:shadow-xs"
    >
      {views.map(([key, label, Icon]) => (
        <Button
          key={key}
          size="sm"
          variant={view === key ? 'secondary' : 'ghost'}
          aria-pressed={view === key}
          onClick={() => changeView(key)}
          className="pointer-coarse:min-h-10 @max-[26rem]/dashboard:flex-1 @max-[26rem]/dashboard:px-1.5"
        >
          <Icon aria-hidden className="@max-[22rem]/dashboard:hidden" />
          {label}
        </Button>
      ))}
    </div>
  )
  if (onBoard)
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-2">
          {switcher}
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground @min-[30rem]/dashboard:ml-1">
            <LockKeyhole aria-hidden className="size-3.5" /> Private
            <span className="@max-[30rem]/dashboard:sr-only"> discussions</span>
          </span>
        </div>
        <Suspense
          fallback={
            <p role="status" className="m-auto text-muted-foreground">
              Loading discussions…
            </p>
          }
        >
          {discussions}
        </Suspense>
      </div>
    )
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {switcher}
        {data && (
          <p
            className="ml-auto text-xs text-muted-foreground tabular-nums @min-[30rem]/dashboard:ml-1"
            role="status"
          >
            {data.matching !== data.total ? data.matching + ' of ' : ''}
            {data.total} <span className="@max-[26rem]/dashboard:sr-only">work </span>
            {data.total === 1 ? 'item' : 'items'}
          </p>
        )}
        <div className="grid w-full min-w-0 grid-cols-3 gap-1.5 @min-[30rem]/dashboard:gap-2 @min-[720px]/dashboard:flex @min-[60rem]/dashboard:w-auto @min-[60rem]/dashboard:flex-1">
          <div className="relative col-span-full min-w-0 @min-[720px]/dashboard:min-w-40 @min-[720px]/dashboard:flex-1">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground"
            />
            <Input
              aria-label="Search work"
              type="search"
              value={search}
              maxLength={160}
              placeholder="Search work, agent or ID"
              className="pl-9"
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <select
            className={selectClass}
            aria-label="Source"
            value={input.source ?? ''}
            onChange={(e) => filter({ source: workSource.safeParse(e.target.value).data })}
          >
            <option value="">Source</option>
            {workSource.options.map((source) => (
              <option key={source} value={source}>
                {sourceLabels[source]}
              </option>
            ))}
          </select>
          <select
            className={selectClass}
            aria-label="Status"
            value={input.status ?? ''}
            onChange={(e) => filter({ status: workStatus.safeParse(e.target.value).data })}
          >
            <option value="">Status</option>
            {workStatus.options.map((status) => (
              <option key={status} value={status}>
                {statusLabels[status]}
              </option>
            ))}
          </select>
          <select
            className={selectClass + ' @min-[60rem]/dashboard:max-w-40'}
            aria-label="Agent"
            value={input.agent ?? ''}
            onChange={(e) => filter({ agent: e.target.value || undefined })}
          >
            <option value="">Agent</option>
            {input.agent && !data?.people.some((person) => person.id === input.agent) && (
              <option value={input.agent}>{input.agent}</option>
            )}
            {data?.people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
          {filtered && (
            <Button size="sm" variant="ghost" className="h-9" onClick={reset}>
              <X aria-hidden />
              Clear
            </Button>
          )}
        </div>
      </div>
      {data && (data.matching > visible || !!data.replies?.total) && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          {visible > 0 && data.matching > visible && (
            <p>
              Showing items {offset + 1}–{offset + visible} of {data.matching} by latest update.
              Lane counts reflect this page.
            </p>
          )}
          {!!data.replies?.total && (
            <a
              href="#outgoing-replies"
              aria-label="Outgoing replies across all matching work"
              className="inline-flex min-h-7 items-center gap-2 font-medium text-primary hover:underline"
            >
              <MessageSquareReply aria-hidden className="size-4" />
              Outgoing replies
              {data.replies.counts.unknown > 0 && (
                <span className="text-amber-700 dark:text-amber-300">
                  {data.replies.counts.unknown} unconfirmed
                </span>
              )}
              {data.replies.counts.failed > 0 && (
                <span className="text-destructive">{data.replies.counts.failed} failed</span>
              )}
            </a>
          )}
        </div>
      )}
      {!data ? (
        <QueryState query={query} />
      ) : visible ? (
        <div className="grid min-w-0 items-start gap-5">
          {timeline ? (
            <Timeline items={data.items} open={open} />
          ) : (
            <Kanban board={board} open={open} replies={replies} />
          )}
          <RailContent>
            <Insights
              board={board}
              items={data.items}
              selectSource={(value) =>
                filter({ source: input.source === value ? undefined : value })
              }
              selectAgent={(value) => filter({ agent: input.agent === value ? undefined : value })}
            />
          </RailContent>
        </div>
      ) : (
        <EmptyState
          title={data.total ? 'No matching work' : 'No work yet'}
          description={
            offset
              ? 'The results changed. Return to the first page.'
              : data.total
                ? 'Try a different search or clear the filters.'
                : 'Tasks, discussions, conversations and Slack requests will appear here.'
          }
        >
          {offset > 0 && (
            <Button variant="outline" onClick={() => setInput({ ...input, offset: 0 })}>
              First page
            </Button>
          )}
        </EmptyState>
      )}
      {/* A live deletion can empty this Work page while earlier replies still need review. */}
      {!visible && !!data?.replies?.total && (
        <div className="min-w-0">
          <Replies {...replies} />
        </div>
      )}
      {data && visible > 0 && (offset > 0 || visible < data.matching) && (
        <nav aria-label="Work pages" className="flex flex-wrap items-center justify-center gap-3">
          <Button
            size="sm"
            variant="outline"
            disabled={!offset}
            onClick={() => setInput({ ...input, offset: Math.max(0, offset - workPageSize) })}
          >
            <ChevronLeft aria-hidden />
            Previous
          </Button>
          <span className="text-xs text-muted-foreground tabular-nums">
            {offset + 1}–{offset + visible} of {data.matching}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={offset + visible >= data.matching}
            onClick={() => setInput({ ...input, offset: offset + workPageSize })}
          >
            Next
            <ChevronRight aria-hidden />
          </Button>
        </nav>
      )}
      {selection && (
        <Panel title="Work details" close={() => setSelection(undefined)}>
          {selected ? (
            <WorkDetail item={selected} open={open} />
          ) : !data ? (
            <QueryState query={query} />
          ) : !lookup.data ? (
            <QueryState query={lookup} />
          ) : (
            <EmptyState
              title="Work unavailable"
              description="This source is no longer available in the current workspace."
            />
          )}
        </Panel>
      )}
    </div>
  )
}
