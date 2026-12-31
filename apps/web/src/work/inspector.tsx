import { useNavigate, useSearch } from '@tanstack/react-router'
import { WorkAgents } from './agents.tsx'
import { WorkDiscussion } from './discussion.tsx'
import { RunForm, WorkRuns } from './runs.tsx'
import { RequestStatusChoice } from './request-inspector.tsx'
import type { DiscussionMessage } from '@piteser/core/discussion'
import { useState } from 'react'
import {
  Bot,
  Check,
  ChevronRight,
  Clock3,
  History,
  Link2,
  ListChecks,
  MessageSquare,
  MessagesSquare,
  Pencil,
  Play,
  Plus,
  Unlink,
  UserRound,
} from 'lucide-react'
import { canTransition, closed, workStatus, type WorkStatus, type Work } from '@piteser/core/work'
import { viewNames, type Receipt } from '../../contract.ts'
import type { WorkDetail } from '../../work-contract.ts'
import { Button } from '../components/ui/button.tsx'
import { Choice, Panel } from '../components/ui/controls.tsx'
import { sender } from '../components/message-parts.tsx'
import { Detail } from '../components/messages.tsx'
import { SourceIcon } from '../components/workspace-sidebar.tsx'
import { useSaveWork } from './data.ts'
import { LinkForm, StatusForm, WorkForm } from './forms.tsx'
import { excerpt, labels, Priority, stamp, Status } from './parts.tsx'

const tabs = [
  ['requests', 'Requests', MessageSquare],
  ['discussion', 'Discussion', MessagesSquare],
  ['agents', 'Agents', Bot],
  ['runs', 'Runs', Play],
  ['sources', 'Sources', Link2],
  ['history', 'History', History],
] as const
type Dialog =
  | { item: Work; mode: 'edit' | 'link' | 'evidence' | 'waiting' | 'completed' | 'cancelled' }
  | { item: Work; mode: 'unlink'; linkId: number }
  | { item: Work; mode: 'run'; from?: DiscussionMessage }

export function WorkInspector({ data }: { data: WorkDetail }) {
  const { item, sources, requests, history, sample } = data
  const navigate = useNavigate()
  const { definition: d, state } = item
  const { section: tab = 'requests' } = useSearch({ from: '/work' })
  function setTab(section: (typeof tabs)[number][0]) {
    void navigate({
      to: '/work',
      search: { id: item.id, section },
      replace: true,
      resetScroll: false,
    })
  }
  const totals = {
    requests: requests.length,
    discussion: data.discussion.messages.length,
    agents: data.agents.filter((a) => a.participation?.status === 'joined').length,
    runs: data.runs.items.length,
    sources: sources.length,
    history: history.length,
  }
  const [source, setSource] = useState<Receipt>()
  const [dialog, setDialog] = useState<Dialog>()
  const close = () => setDialog(undefined)
  const save = useSaveWork(close)
  const props = { onClose: close, onSaved: close }
  const target = { id: item.id, version: item.version }
  const count = (status: (typeof requests)[number]['status']) =>
    requests.filter((r) => r.status === status).length
  function change(status: WorkStatus) {
    if (state.status === status || save.isPending) return
    if (status === 'active' || status === 'open')
      save.mutate({ action: 'transition', ...target, state: { status } })
    else setDialog({ item, mode: status })
  }
  return (
    <article className="work-body">
      <div className="work-meta">
        <span className="work-code">W-{item.id}</span>
        {d.project && (
          <>
            <ChevronRight size={13} />
            <span>{d.project}</span>
          </>
        )}
        <span className="grow" />
        {!closed(state.status) && (
          <Button size="small" variant="ghost" onClick={() => setDialog({ item, mode: 'edit' })}>
            <Pencil size={14} />
            Edit
          </Button>
        )}
        <Button size="small" onClick={() => setDialog({ item, mode: 'link' })}>
          <Plus size={15} />
          Link source
        </Button>
      </div>
      <h2>{d.title}</h2>
      <div className="work-props">
        <Choice
          label="Work status"
          value={state.status}
          choices={workStatus.options
            .filter((s) => s === state.status || canTransition(state.status, s))
            .map((value) => ({
              value,
              label: value === 'open' && closed(state.status) ? 'Reopen' : labels[value],
            }))}
          onChange={change}
        >
          <Status status={state.status} />
        </Choice>
        <span>
          <Priority value={d.priority} />
          {d.priority[0]!.toUpperCase() + d.priority.slice(1)}
        </span>
        <span>
          <UserRound size={14} />
          {d.owner ?? 'Unassigned'}
        </span>
        {d.period && (
          <span>
            {d.period.from} – {d.period.to}
          </span>
        )}
        {closed(state.status) ? (
          <Button size="small" disabled={save.isPending} onClick={() => change('open')}>
            Reopen
          </Button>
        ) : (
          <Button size="small" disabled={save.isPending} onClick={() => change('completed')}>
            <Check size={15} />
            Complete
          </Button>
        )}
      </div>
      {save.error && !dialog && (
        <p className="notice" role="alert">
          {save.error.message}
        </p>
      )}
      {state.status === 'completed' && (
        <div className="work-result">
          <strong>Result</strong>
          <p>{state.summary}</p>
          <strong>Evidence</strong>
          <p>{state.evidence}</p>
        </div>
      )}
      {'reason' in state && (
        <div className="work-result reason">
          <Clock3 size={15} />
          {state.reason}
        </div>
      )}
      <p className="work-objective">{d.objective}</p>
      <h3>
        <ListChecks size={17} />
        Completion criteria
      </h3>
      <ul className="work-checks">
        {d.acceptanceCriteria.map((c, i) => (
          <li key={i}>{c}</li>
        ))}
      </ul>
      <div className="work-tabs" role="group" aria-label="Work sections">
        {tabs.map(([key, title, Icon]) => (
          <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>
            <Icon size={15} />
            {title} <span>{totals[key]}</span>
          </button>
        ))}
      </div>
      {tab === 'discussion' && (
        <WorkDiscussion data={data} onReview={(from) => setDialog({ item, mode: 'run', from })} />
      )}
      {tab === 'runs' && <WorkRuns data={data} onCreate={() => setDialog({ item, mode: 'run' })} />}
      {tab === 'agents' && (
        <WorkAgents data={data} onEvidence={() => setDialog({ item, mode: 'evidence' })} />
      )}
      {tab === 'requests' && (
        <>
          {requests.length > 0 && (
            <div className="work-progress">
              <strong>{count('accepted')} pending</strong>
              <span>{count('fulfilled')} fulfilled</span>
              {(['proposed', 'declined', 'withdrawn'] as const).map(
                (status) =>
                  count(status) > 0 && (
                    <span key={status}>
                      {count(status)} {status}
                    </span>
                  ),
              )}
            </div>
          )}
          {requests.map((request) => {
            const ref = request.eventRef
            const event = sources.find(
              (s) =>
                s.event.source === ref.source &&
                s.event.accountId === ref.accountId &&
                s.event.eventId === ref.eventId,
            )?.event
            return (
              <div key={request.id} className="work-request">
                <button
                  className="work-origin"
                  title="Open request"
                  onClick={() =>
                    void navigate({ to: '/work', search: { view: 'requests', id: request.id } })
                  }
                >
                  <span>
                    <SourceIcon value={ref.source} />
                    {event ? sender(event, sample) : request.requestedBy}
                    <small>
                      R-{request.id} · {viewNames[ref.source]}
                    </small>
                  </span>
                  <span>{request.description}</span>
                  {request.expectedResponse && (
                    <small className="block">Expected response · {request.expectedResponse}</small>
                  )}
                </button>
                <RequestStatusChoice item={request} compact />
              </div>
            )
          })}
          {!requests.length && <p className="work-progress">No linked requests.</p>}
        </>
      )}
      {tab === 'sources' && (
        <>
          {sources.map((s) => (
            <div key={s.event.seq} className="work-request">
              <button className="work-origin" onClick={() => setSource(s.event)}>
                <span>
                  <SourceIcon value={s.event.source} />
                  {sender(s.event, sample)}{' '}
                  <small>
                    {s.role} · {stamp(s.event.receivedAt)}
                  </small>
                </span>
                <span className="work-excerpt">{excerpt(s.event, sample) || 'Attachment'}</span>
              </button>
              {s.id === null ? (
                <Button variant="ghost" size="small" onClick={() => setTab('requests')}>
                  Requests
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={'Unlink event ' + s.event.seq}
                  onClick={() => {
                    save.reset()
                    setDialog({ mode: 'unlink', item, linkId: s.id! })
                  }}
                >
                  <Unlink size={14} />
                </Button>
              )}
            </div>
          ))}
          {!sources.length && <p className="work-progress">No linked sources.</p>}
        </>
      )}
      {tab === 'history' && (
        <ol className="work-history">
          {history.map((h) => (
            <li key={h.version}>
              <span className="work-code">v{h.version}</span>
              <div>
                {h.note}
                {h.detail && <p>{h.detail}</p>}
                {h.evidence && <p>Evidence · {h.evidence}</p>}
              </div>
              <time>{stamp(h.at)}</time>
            </li>
          ))}
        </ol>
      )}
      {source && <Detail message={source} sample={sample} onClose={() => setSource(undefined)} />}
      {dialog &&
        (dialog.mode === 'run' ? (
          <RunForm
            data={data}
            version={dialog.item.version}
            from={dialog.from}
            onClose={close}
            onSaved={() => {
              close()
              setTab('runs')
            }}
          />
        ) : dialog.mode === 'edit' ? (
          <WorkForm item={dialog.item} {...props} />
        ) : dialog.mode === 'link' || dialog.mode === 'evidence' ? (
          <LinkForm
            initialRole={dialog.mode === 'evidence' ? 'evidence' : 'request'}
            sample={sample}
            target={{
              id: dialog.item.id,
              version: dialog.item.version,
              title: dialog.item.definition.title,
            }}
            {...props}
          />
        ) : dialog.mode === 'unlink' ? (
          <Panel title="Unlink source?" onClose={close}>
            <div className="work-form">
              <p>
                This removes the source link. Requests, the original event and history will stay
                intact.
              </p>
              {save.error && <p role="alert">{save.error.message}</p>}
              <div className="work-actions">
                <Button onClick={close}>Cancel</Button>
                <Button
                  variant="solid"
                  disabled={save.isPending}
                  onClick={() =>
                    save.mutate({
                      action: 'unlink',
                      id: dialog.item.id,
                      version: dialog.item.version,
                      linkId: dialog.linkId,
                    })
                  }
                >
                  Unlink source
                </Button>
              </div>
            </div>
          </Panel>
        ) : (
          <StatusForm status={dialog.mode} item={dialog.item} {...props} />
        ))}
    </article>
  )
}
