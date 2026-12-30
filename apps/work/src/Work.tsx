import { id } from '@piteser/core'
import {
  matchesWork,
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
  useDomain,
  statusLabels,
  sourceLabels,
} from '@piteser/dashboard'
import { Button, Panel } from '@piteser/ui'
import { ChevronLeft, ChevronRight, Columns3, ListTree, Search, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Insights } from './Insights.tsx'
import { Kanban, Timeline, WorkDetail } from './items.tsx'
import { Replies } from './Replies.tsx'

const selectClass = 'h-9 min-w-0 rounded-lg border border-input bg-background px-2 text-sm'

export default function Work() {
  const params = new URLSearchParams(location.search)
  const [timeline, setTimeline] = useState(() => params.get('view') === 'timeline')
  const [selection, setSelection] = useState<WorkRef | undefined>(
    () => workRef.safeParse({ kind: params.get('kind'), id: params.get('id') }).data,
  )
  const [search, setSearch] = useState('')
  const [input, setInput] = useState<WorkQuery>(() => ({
    agent: id.safeParse(params.get('agent')).data,
    status: workStatus.safeParse(params.get('status')).data,
    source: workSource.safeParse(params.get('source')).data,
  }))
  // Keep filters and the current work reference shareable. Search can contain
  // message text, so never include it in the URL.
  useEffect(() => {
    const url = new URL(location.href)
    for (const [key, value] of Object.entries({
      view: timeline ? 'timeline' : undefined,
      kind: selection?.kind,
      id: selection?.id,
      agent: input.agent,
      source: input.source,
      status: input.status,
    })) {
      if (value) url.searchParams.set(key, value)
      else url.searchParams.delete(key)
    }
    history.replaceState(history.state, '', url)
  }, [timeline, selection, input.agent, input.source, input.status])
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

  const query = useDomain('work', workResult, {
    ...input,
    replyOffset: timeline ? undefined : (input.replyOffset ?? 0),
    timeline,
  })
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
    { enabled: !!selection && !picked?.events && !!data },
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
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="group"
          aria-label="Work views"
          className="inline-flex gap-1 rounded-xl border bg-card p-1"
        >
          <Button
            size="sm"
            variant={timeline ? 'ghost' : 'secondary'}
            aria-pressed={!timeline}
            onClick={() => setTimeline(false)}
          >
            <Columns3 aria-hidden />
            Kanban
          </Button>
          <Button
            size="sm"
            variant={timeline ? 'secondary' : 'ghost'}
            aria-pressed={timeline}
            onClick={() => setTimeline(true)}
          >
            <ListTree aria-hidden />
            Timeline
          </Button>
        </div>
        {data && (
          <p className="ml-auto text-xs text-muted-foreground tabular-nums sm:ml-1" role="status">
            {data.matching !== data.total ? data.matching + ' of ' : ''}
            {data.total} work {data.total === 1 ? 'item' : 'items'}
          </p>
        )}
        <div className="grid w-full min-w-0 grid-cols-3 gap-1.5 sm:gap-2 md:flex lg:w-auto lg:flex-1">
          <div className="relative col-span-full min-w-0 md:flex-1">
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
            <option value="">All sources</option>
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
            <option value="">All statuses</option>
            {workStatus.options.map((status) => (
              <option key={status} value={status}>
                {statusLabels[status]}
              </option>
            ))}
          </select>
          <select
            className={selectClass + ' lg:max-w-48'}
            aria-label="Agent"
            value={input.agent ?? ''}
            onChange={(e) => filter({ agent: e.target.value || undefined })}
          >
            <option value="">All agents</option>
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
      {data && visible > 0 && data.matching > visible && (
        <p className="text-xs text-muted-foreground">
          Showing items {offset + 1}–{offset + visible} of {data.matching} by latest update. Lane
          counts reflect this page.{' '}
          {!!data.replies?.total && (
            <a href="#outgoing-replies" className="font-medium text-primary hover:underline">
              Outgoing replies across all matching work
            </a>
          )}
        </p>
      )}
      {!data ? (
        <QueryState query={query} />
      ) : visible ? (
        <div className="grid min-w-0 items-start gap-3 xl:grid-cols-[minmax(0,1fr)_224px] 2xl:grid-cols-[minmax(0,1fr)_244px]">
          {timeline ? (
            <Timeline items={data.items} open={open} />
          ) : (
            <Kanban items={data.items} open={open} replies={replies} />
          )}
          <Insights
            items={data.items}
            selectSource={(value) => filter({ source: input.source === value ? undefined : value })}
            selectAgent={(value) => filter({ agent: input.agent === value ? undefined : value })}
          />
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
