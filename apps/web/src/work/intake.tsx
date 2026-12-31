import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  AlarmClock,
  Bell,
  ChevronDown,
  CircleAlert,
  CircleDashed,
  EyeOff,
  Inbox,
  Layers,
  Link2,
  ListFilter,
  MessageSquare,
  RefreshCw,
  Settings2,
  TriangleAlert,
} from 'lucide-react'
import { viewNames, type Receipt } from '../../contract.ts'
import { type IntakeRow, intakeFilter, type IntakeFilter } from '../../intake-contract.ts'
import { useSidebar } from '../components/ui/sidebar.tsx'
import { Button } from '../components/ui/button.tsx'
import { Choice, Panel } from '../components/ui/controls.tsx'
import { PageTitle } from '../components/page-title.tsx'
import { Detail } from '../components/messages.tsx'
import { SourceIcon } from '../components/workspace-sidebar.tsx'
import { stamp } from './parts.tsx'
import { Actions, field } from './form-parts.tsx'
import { useIntake, useIntakeEvents, useIntakeSave } from './intake-data.ts'
import { PolicyManager } from './intake-policy.tsx'
import './intake.css'

const filters = {
  review: ['Needs review', Inbox],
  all: ['All decisions', Layers],
  watch: ['Watching', AlarmClock],
  ignore: ['Ignored', EyeOff],
  propose: ['Requests', MessageSquare],
  link: ['Suggested links', Link2],
  notify: ['Notifications', Bell],
  escalate: ['Escalations', TriangleAlert],
  failed: ['Failed', CircleAlert],
  pending: ['Queued', CircleDashed],
} as const
const labels = {
  ignore: 'Ignored',
  watch: 'Watching',
  notify: 'Notification',
  escalate: 'Escalation',
  failed: 'Review failed',
  cancelled: 'Cancelled',
  pending: 'Queued',
  link: 'Suggested link',
  propose: 'Request',
}
function Events({ id, onClose }: { id: number; onClose: () => void }) {
  const events = useIntakeEvents(id)
  const [selected, setSelected] = useState<Receipt>()
  if (selected)
    return <Detail message={selected} sample={null} onClose={() => setSelected(undefined)} />
  return (
    <Panel title="Decision sources" onClose={onClose} drawer>
      {events.isError && <p role="alert">Couldn’t load the original events.</p>}
      {events.isPending && <p role="status">Loading events…</p>}
      {events.data?.map((e, i) => (
        <button key={e.seq} className="intake-original" onClick={() => setSelected(e)}>
          <span className="work-meta">
            <SourceIcon value={e.source} />
            {i === 0 ? 'Current event' : 'Earlier event'} · #{e.seq} · {stamp(e.receivedAt)}
          </span>
          <strong>{e.text.slice(0, 400) || e.kind}</strong>
          <span>Open details</span>
        </button>
      ))}
    </Panel>
  )
}

function Decision({ row }: { row: IntakeRow }) {
  const save = useIntakeSave()
  const navigate = useNavigate()
  const [modal, setModal] = useState<'events' | 'apply' | 'promote'>()
  const close = () => setModal(undefined)
  const ready = !row.feedback && row.action !== 'pending' && row.action !== 'cancelled'
  const { id, workId, requestId } = row
  const feedback = {
    dismiss: 'Dismissed',
    useful: 'Marked useful',
    apply: 'Link applied',
    promote: 'Request recorded',
  }
  return (
    <article className="intake-decision">
      <div className="work-meta">
        <span className={'intake-result ' + row.action}>{labels[row.action]}</span>
        <strong>{row.project}</strong>
        <SourceIcon value={row.source} />
        {viewNames[row.source]} · {row.target}
        <time>{stamp(row.at)}</time>
      </div>
      <h3>{row.preview || row.kind.replaceAll('_', ' ')}</h3>
      <p>{row.reason || 'Waiting for the intake agent.'}</p>
      <div className="intake-line">
        {requestId && (
          <Button
            size="small"
            onClick={() =>
              void navigate({ to: '/work', search: { view: 'requests', id: requestId } })
            }
          >
            Open R-{requestId}
          </Button>
        )}
        {workId && (
          <Button
            size="small"
            title={row.workTitle ?? ''}
            onClick={() => void navigate({ to: '/work', search: { id: workId } })}
          >
            Open W-{workId}
          </Button>
        )}
        <Button variant="ghost" size="small" onClick={() => setModal('events')}>
          {row.related.length ? 'Sources (' + (row.related.length + 1) + ')' : 'Original event'}
        </Button>
        {ready && row.canLink && (
          <Button size="small" disabled={save.isPending} onClick={() => setModal('apply')}>
            Review link
          </Button>
        )}
        {ready && row.canRetry && (
          <Button
            size="small"
            disabled={save.isPending}
            onClick={() => save.mutate({ action: 'retry', id })}
          >
            Retry
          </Button>
        )}
        {ready && !requestId && (
          <Button size="small" disabled={save.isPending} onClick={() => setModal('promote')}>
            Propose request
          </Button>
        )}
      </div>
      {ready && workId && !row.canLink && (
        <p>The Work or policy changed. Review the item before linking manually.</p>
      )}
      <div className="intake-line intake-feedback">
        <span className="grow">
          {row.model} · #{row.seq}
        </span>
        {row.feedback && (
          <span>
            {feedback[row.feedback]} · {stamp(row.reviewedAt!)}
          </span>
        )}
        {ready && (
          <>
            <Button
              size="small"
              variant="ghost"
              disabled={save.isPending}
              onClick={() => save.mutate({ action: 'useful', id })}
            >
              Useful
            </Button>
            <Button
              size="small"
              variant="ghost"
              disabled={save.isPending}
              title="Dismiss this decision only"
              onClick={() => save.mutate({ action: 'dismiss', id })}
            >
              Dismiss
            </Button>
          </>
        )}
      </div>
      {save.error && !modal && (
        <p className="notice" role="alert">
          {save.error.message}
        </p>
      )}
      {modal === 'events' && <Events id={id} onClose={close} />}
      {(modal === 'promote' || modal === 'apply') && (
        <Panel
          title={modal === 'apply' ? 'Review suggested link' : 'Propose a request'}
          onClose={close}
        >
          <form
            className="work-form"
            onSubmit={(e) => {
              e.preventDefault()
              save.mutate(
                modal === 'apply'
                  ? { action: 'apply', id }
                  : {
                      action: 'promote',
                      id,
                      description: field(new FormData(e.currentTarget), 'description'),
                    },
                { onSuccess: close },
              )
            }}
          >
            {modal === 'apply' ? (
              <>
                <strong>
                  W-{workId} · {row.workTitle}
                </strong>
                <p>
                  Link event #{row.seq} as {row.role}. This revises Work and can restart agent
                  reviews and automatic Runs on enabled projects.
                </p>
                <p>{row.preview}</p>
              </>
            ) : (
              <>
                <label>
                  Request description
                  <textarea
                    name="description"
                    rows={4}
                    maxLength={1000}
                    required
                    defaultValue={row.preview}
                  />
                </label>
                <p>
                  This creates a shared, unassigned proposal from event #{row.seq} or opens the
                  existing reference.
                </p>
              </>
            )}
            <Actions
              save={save}
              label={modal === 'apply' ? 'Apply link' : 'Save proposal'}
              onClose={close}
            />
          </form>
        </Panel>
      )}
    </article>
  )
}

export function Intake() {
  const [filter, setFilter] = useState<IntakeFilter>('review')
  const [project, setProject] = useState<number>()
  const [picker, setPicker] = useState(false)
  const [policies, setPolicies] = useState(false)
  const navigate = useNavigate()
  const { isMobile } = useSidebar()
  const list = useIntake(filter, project)
  const data = list.data?.pages[0]
  const paired = data?.paired || data?.sample
  const rows = list.data?.pages.flatMap((p) => p.rows) ?? []
  const views = (
    <nav aria-label="Work views" className="work-views">
      <button className="room" onClick={() => void navigate({ to: '/work', search: {} })}>
        <Layers size={15} />
        All work
      </button>
      <button
        className="room"
        onClick={() => void navigate({ to: '/work', search: { view: 'requests' } })}
      >
        <MessageSquare size={15} />
        All requests
      </button>
      <button
        className="room"
        aria-current="true"
        onClick={() => {
          setPicker(false)
          setFilter('review')
          setProject(undefined)
        }}
      >
        <ListFilter size={15} />
        Intake<span className="work-total">{data?.review}</span>
      </button>
      <h3>Decisions</h3>
      {intakeFilter.options.map((value) => {
        const [title, Icon] = filters[value]
        return (
          <button
            key={value}
            className="room"
            aria-current={filter === value ? 'true' : undefined}
            onClick={() => {
              setPicker(false)
              setFilter(value)
            }}
          >
            <Icon size={15} />
            {title}
          </button>
        )
      })}
    </nav>
  )
  return (
    <div className={isMobile ? 'work-mobile' : 'source-layout work-layout'}>
      {!isMobile && (
        <aside className="source-sidebar work-sidebar" aria-label="Work navigation">
          <h2>Views</h2>
          {views}
        </aside>
      )}
      <div className="source-main">
        <div className="workspace work-page">
          <div className="page-head">
            <PageTitle title="Intake" sample={!!data?.sample} />
            <div className="tools">
              <Button
                size="icon"
                title="Refresh intake"
                aria-label="Refresh intake"
                disabled={list.isFetching}
                onClick={() => void list.refetch()}
              >
                <RefreshCw size={15} />
              </Button>
              {paired && (
                <Button variant="solid" onClick={() => setPolicies(true)}>
                  <Settings2 size={15} />
                  Policies
                </Button>
              )}
            </div>
          </div>
          <div className="work-picker intake-filters">
            {isMobile ? (
              <Button
                size="small"
                aria-label={'Work views, ' + filters[filter][0]}
                onClick={() => setPicker(true)}
              >
                {filters[filter][0]}
                <ChevronDown size={14} />
              </Button>
            ) : (
              <strong>{filters[filter][0]}</strong>
            )}
            {!!data?.policies.length && (
              <Choice
                label="Project"
                value={String(project ?? 'all')}
                onChange={(value) => setProject(value === 'all' ? undefined : Number(value))}
                choices={[
                  { value: 'all', label: 'All projects' },
                  ...data.policies.map((p) => ({ value: String(p.id), label: p.policy.project })),
                ]}
              />
            )}
          </div>
          {picker && (
            <Panel title="Work views" onClose={() => setPicker(false)}>
              {views}
            </Panel>
          )}
          <section
            className="work-inspector intake-list"
            aria-label="Intake decisions"
            key={filter + '-' + project}
          >
            {list.isError && (
              <p role="alert" className="notice">
                Couldn’t load intake. Refresh to try again.
              </p>
            )}
            {list.isPending && (
              <p role="status" className="empty-list">
                Loading decisions…
              </p>
            )}
            {data && !paired && (
              <p className="empty-list">Open the paired workspace to manage intake decisions.</p>
            )}
            {data && paired && (
              <>
                {data.sample && (
                  <p className="intake-hint">
                    Sample agent · Enable a Manual source with event text, then submit a note under
                    Ingestion.
                  </p>
                )}
                {!data.model && (
                  <p className="intake-hint">
                    Set PITESER_INTAKE_MODEL on the paired host to start the intake agent.
                  </p>
                )}
                {!rows.length && (
                  <div className="empty-list">
                    <Inbox size={25} />
                    {data.policies.length
                      ? filter === 'review'
                        ? 'Nothing needs review.'
                        : 'No matching decisions.'
                      : 'Choose the sources your project should review.'}
                    {!data.policies.length && (
                      <Button size="small" onClick={() => setPolicies(true)}>
                        Set up intake
                      </Button>
                    )}
                  </div>
                )}
                {rows.map((row) => (
                  <Decision row={row} key={row.id} />
                ))}
                {list.hasNextPage && (
                  <Button disabled={list.isFetching} onClick={() => void list.fetchNextPage()}>
                    Load more
                  </Button>
                )}
              </>
            )}
          </section>
          {policies && data && (
            <PolicyManager
              data={data}
              onClose={() => {
                setPolicies(false)
                setProject(undefined)
              }}
            />
          )}
        </div>
      </div>
    </div>
  )
}
