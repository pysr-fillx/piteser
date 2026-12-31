import { useNavigate } from '@tanstack/react-router'
import { useIntakeCount } from './intake-data.ts'
import { ListFilter } from 'lucide-react'
import { requestStatus } from '@piteser/core/request'
import { useState } from 'react'
import {
  Bot,
  Inbox,
  MessageSquare,
  BellDot,
  ChevronDown,
  Layers,
  ListChecks,
  Search,
  X,
} from 'lucide-react'
import { closed, workStatus } from '@piteser/core/work'
import type { WorkFilter, WorkRow, RequestFilter } from '../../work-contract.ts'
import { Button } from '../components/ui/button.tsx'
import { Panel } from '../components/ui/controls.tsx'
import { relative } from '../components/message-parts.tsx'
import { SourceIcon } from '../components/workspace-sidebar.tsx'
import type { useWorkList, useRequestList } from './data.ts'
import { labels, Priority, StatusIcon, requestLabels, RequestIcon } from './parts.tsx'

function Row({
  row,
  active,
  now,
  onSelect,
}: {
  row: WorkRow
  active: boolean
  now: number
  onSelect: () => void
}) {
  return (
    <button className="work-row" aria-current={active ? 'true' : undefined} onClick={onSelect}>
      <span className="work-row-title">
        <StatusIcon status={row.status} />
        <span className="sr-only">{labels[row.status]}</span>
        <strong>{row.title}</strong>
      </span>
      <span className="work-row-info">
        <span className="work-code">W-{row.id}</span>
        <Priority value={row.priority} />
        {row.project && <span className="truncate">{row.project}</span>}
        {closed(row.status) && row.pending > 0 && (
          <span className="work-follow" title="Follow-up" aria-label="Follow-up">
            <BellDot size={13} />
          </span>
        )}
        <span className="work-sources">
          {row.joined > 0 && (
            <span
              className="work-joined"
              title={row.joined + (row.joined === 1 ? ' agent joined' : ' agents joined')}
            >
              <Bot size={14} />
              {row.joined}
            </span>
          )}
          {row.sources.map((s) => (
            <SourceIcon value={s} key={s} />
          ))}
        </span>
        <time>{relative(now, row.updatedAt)}</time>
      </span>
    </button>
  )
}

export function WorkSidebar({
  mobile,
  filter,
  text,
  requestMode,
  work,
  requests,
  requestFilter,
  onFilter,
  onRequestFilter,
  current,
  onChange,
  onSelect,
  onCreate,
}: {
  mobile: boolean
  filter: WorkFilter
  text: string
  requestMode: boolean
  work: ReturnType<typeof useWorkList>
  requests: ReturnType<typeof useRequestList>
  requestFilter: RequestFilter
  onFilter: (filter: WorkFilter) => void
  onRequestFilter: (filter: RequestFilter) => void
  current: number | undefined
  onChange: (text: string) => void
  onSelect: (id: number) => void
  onCreate: () => void
}) {
  const [picker, setPicker] = useState(false)
  const navigate = useNavigate()
  const intake = useIntakeCount()
  const list = requestMode ? requests : work
  const page = list.data?.pages[0]
  const workCounts = work.data?.pages[0]?.counts
  const requestCounts = requests.data?.pages[0]?.counts
  const name = requestMode ? 'requests' : 'work'
  const currentView = requestMode ? requestLabels[requestFilter] : labels[filter]
  const activeCount = requestMode ? requestCounts?.[requestFilter] : workCounts?.[filter]
  const filtered = text || (requestMode ? requestFilter : filter) !== 'all'
  const shortcut = requestMode ? requestFilter === 'unassigned' : filter === 'followup'
  function select(view: 'work' | 'requests', choose: () => void) {
    setPicker(false)
    if (requestMode !== (view === 'requests')) {
      void navigate({ to: '/work', search: view === 'requests' ? { view: 'requests' } : {} })
      return
    }
    choose()
    onChange(text)
  }
  function workView(value: WorkFilter) {
    return (
      <button
        className="room"
        key={value}
        aria-current={!requestMode && filter === value ? 'true' : undefined}
        onClick={() => select('work', () => onFilter(value))}
      >
        {value === 'all' ? (
          <Layers size={15} />
        ) : value === 'followup' ? (
          <BellDot size={15} />
        ) : (
          <StatusIcon status={value} />
        )}
        {labels[value]} <span className="work-total">{workCounts?.[value] ?? '–'}</span>
      </button>
    )
  }
  function requestView(value: RequestFilter) {
    return (
      <button
        className="room"
        key={value}
        aria-current={requestMode && requestFilter === value ? 'true' : undefined}
        onClick={() => select('requests', () => onRequestFilter(value))}
      >
        {value === 'all' ? (
          <MessageSquare size={15} />
        ) : value === 'unassigned' ? (
          <Inbox size={15} />
        ) : (
          <RequestIcon status={value} />
        )}
        {requestLabels[value]} <span className="work-total">{requestCounts?.[value] ?? '–'}</span>
      </button>
    )
  }
  const views = (
    <nav aria-label="Work views" className="work-views">
      {workView('all')}
      {requestView('all')}
      <button
        className="room"
        onClick={() => void navigate({ to: '/work', search: { view: 'intake' } })}
      >
        <ListFilter size={15} /> Intake
        {!!intake.data?.review && (
          <span className="work-total intake-count">{intake.data.review}</span>
        )}
      </button>
      {requestMode ? requestView('unassigned') : workView('followup')}
      <h3>Status</h3>
      {requestMode ? requestStatus.options.map(requestView) : workStatus.options.map(workView)}
    </nav>
  )
  return (
    <aside
      className="source-sidebar work-sidebar"
      aria-label="Work navigation"
      hidden={mobile && current !== undefined}
    >
      {mobile ? (
        <div className="work-picker">
          <Button
            size="small"
            aria-haspopup="dialog"
            aria-label={'Work views, ' + currentView}
            onClick={() => setPicker(true)}
          >
            {shortcut ? 'All views' : currentView + ' ' + (activeCount ?? '–')}
            <ChevronDown size={14} />
          </Button>
          <Button
            size="small"
            variant="ghost"
            aria-pressed={shortcut}
            onClick={() =>
              requestMode
                ? select('requests', () => onRequestFilter(shortcut ? 'all' : 'unassigned'))
                : select('work', () => onFilter(shortcut ? 'all' : 'followup'))
            }
          >
            {requestMode ? (
              <>
                <Inbox size={15} />
                Unassigned <span>{requestCounts?.unassigned ?? '–'}</span>
              </>
            ) : (
              <>
                <BellDot size={15} />
                Follow-up <span>{workCounts?.followup ?? '–'}</span>
              </>
            )}
          </Button>
          {picker && (
            <Panel title="Work views" onClose={() => setPicker(false)}>
              {views}
            </Panel>
          )}
        </div>
      ) : (
        <>
          <h2>Views</h2>
          {views}
        </>
      )}
      <section className="work-list" aria-label={requestMode ? 'Requests' : 'Work items'}>
        <div className="work-search">
          <label className="search">
            <Search size={15} />
            <input
              type="search"
              aria-label={'Search ' + name}
              placeholder={'Search ' + name}
              title={
                requestMode
                  ? 'Search by description, response, requester or ID'
                  : 'Search by title, request, project or work ID'
              }
              maxLength={200}
              value={text}
              onChange={(e) => onChange(e.target.value)}
            />
            {text && (
              <button aria-label="Clear search" onClick={() => onChange('')}>
                <X size={15} />
              </button>
            )}
          </label>
        </div>
        <div className="work-scroll">
          {requestMode
            ? requests.data?.pages.map((group) =>
                group.rows.map((row) => (
                  <button
                    className="work-row"
                    key={row.id}
                    aria-current={current === row.id ? 'true' : undefined}
                    onClick={() => onSelect(row.id)}
                  >
                    <span className="work-row-title">
                      <RequestIcon status={row.status} />
                      <strong className="work-excerpt">{row.description}</strong>
                    </span>
                    <span className="work-row-info">
                      <span className="work-code">R-{row.id}</span>
                      <span>{requestLabels[row.status]}</span>
                      <span className="work-sources">
                        <SourceIcon value={row.eventRef.source} />
                      </span>
                      <span className="truncate">
                        {row.senderLabel ??
                          group.sample?.[row.requestedBy] ??
                          (row.eventRef.source === 'manual'
                            ? 'You'
                            : row.eventRef.source === 'timer'
                              ? 'Timer'
                              : row.requestedBy)}
                      </span>
                    </span>
                  </button>
                )),
              )
            : work.data?.pages.map((group) =>
                group.rows.map((row) => (
                  <Row
                    row={row}
                    key={row.id}
                    active={row.id === current}
                    onSelect={() => onSelect(row.id)}
                    now={group.now}
                  />
                )),
              )}
          {list.hasNextPage && (
            <div className="load-more">
              <Button disabled={list.isFetching} onClick={() => void list.fetchNextPage()}>
                Load more
              </Button>
            </div>
          )}
          {page && !page.rows.length && (
            <div className="empty-list">
              <ListChecks size={22} />
              <strong>{filtered ? 'No matching ' + name : 'No ' + name + ' yet'}</strong>
              {filtered ? (
                <Button
                  size="small"
                  onClick={() => {
                    onFilter('all')
                    onRequestFilter('all')
                    onChange('')
                  }}
                >
                  Clear filters
                </Button>
              ) : (
                <>
                  <p>
                    Create {requestMode ? 'a request' : 'an outcome'} here or open an event in
                    Ingestion.
                  </p>
                  <Button size="small" onClick={onCreate}>
                    Create {requestMode ? 'request' : 'work'}
                  </Button>
                </>
              )}
            </div>
          )}
          {list.isPending && (
            <p role="status" className="empty-list">
              Loading {name}…
            </p>
          )}
        </div>
      </section>
    </aside>
  )
}
