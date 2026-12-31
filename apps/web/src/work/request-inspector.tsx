import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Check, ChevronRight, History, Layers, Link2, Pencil, Plus, Reply } from 'lucide-react'
import {
  canChangeRequest,
  requestStatus,
  type Request,
  type RequestStatus,
} from '@piteser/core/request'
import { viewNames } from '../../contract.ts'
import type { RequestDetail } from '../../work-contract.ts'
import { Button } from '../components/ui/button.tsx'
import { Choice } from '../components/ui/controls.tsx'
import { sender } from '../components/message-parts.tsx'
import { Detail } from '../components/messages.tsx'
import { SourceIcon } from '../components/workspace-sidebar.tsx'
import { useSaveRequest } from './data.ts'
import { WorkForm } from './forms.tsx'
import { AssignForm, RequestForm } from './request-forms.tsx'
import { excerpt, requestLabels, RequestIcon, stamp } from './parts.tsx'

export function RequestStatusChoice({
  item,
  compact = false,
}: {
  item: Request
  compact?: boolean
}) {
  const save = useSaveRequest()
  function change(status: RequestStatus) {
    if (!save.isPending && canChangeRequest(item.status, status))
      save.mutate({ action: 'transition', id: item.id, version: item.version, status })
  }
  return (
    <div className={'request-status ' + item.status}>
      <Choice
        label={compact ? 'Request ' + item.id : 'Request status'}
        value={item.status}
        choices={requestStatus.options
          .filter((s) => s === item.status || canChangeRequest(item.status, s))
          .map((value) => ({
            value,
            label: compact && value === 'accepted' ? 'Pending' : requestLabels[value],
          }))}
        icon={!compact && <RequestIcon status={item.status} />}
        onChange={change}
      />
      {!compact && item.status === 'proposed' && (
        <>
          <Button size="small" disabled={save.isPending} onClick={() => change('accepted')}>
            <Check size={15} />
            Accept
          </Button>
          <Button
            size="small"
            variant="ghost"
            disabled={save.isPending}
            onClick={() => change('declined')}
          >
            Decline
          </Button>
        </>
      )}
      {!compact && item.status === 'accepted' && (
        <Button size="small" disabled={save.isPending} onClick={() => change('fulfilled')}>
          <Check size={15} />
          Mark fulfilled
        </Button>
      )}
      {save.error && (
        <p className="notice" role="alert">
          {save.error.message}
        </p>
      )}
    </div>
  )
}

export function RequestInspector({ data }: { data: RequestDetail }) {
  const { item, history, event, sample, workTitle } = data
  const navigate = useNavigate()
  const [source, setSource] = useState(false)
  const [dialog, setDialog] = useState<{
    mode: 'edit' | 'assign' | 'unassign' | 'create'
    request: Request
  }>()
  const close = () => setDialog(undefined)
  const openWork = (id: number) => void navigate({ to: '/work', search: { id } })
  const props = { onClose: close, onSaved: close }
  const workId = item.workId
  return (
    <article className="work-body request-body">
      <div className="work-meta">
        <span className="work-code">R-{item.id}</span>
        <ChevronRight size={13} />
        <SourceIcon value={event.source} />
        <span>{sender(event, sample)}</span>
        {data.intakeProject && <span>Intake · {data.intakeProject}</span>}
        <span className="grow" />
        <Button
          size="small"
          variant="ghost"
          onClick={() => setDialog({ mode: 'edit', request: item })}
        >
          <Pencil size={14} />
          Edit
        </Button>
      </div>
      <h2>{item.description}</h2>
      <RequestStatusChoice item={item} />
      {item.expectedResponse && (
        <>
          <h3>
            <Reply size={16} />
            Expected response
          </h3>
          <p className="work-objective">{item.expectedResponse}</p>
        </>
      )}
      <h3>
        <Layers size={16} />
        Work
      </h3>
      <div className="request-assignment">
        {workId === null ? (
          <span>Unassigned</span>
        ) : (
          <button className="work-text" onClick={() => openWork(workId)}>
            W-{workId} · {workTitle}
          </button>
        )}
        <Button size="small" onClick={() => setDialog({ mode: 'assign', request: item })}>
          <Link2 size={14} />
          {workId === null ? 'Assign to work' : 'Move request'}
        </Button>
        {workId === null ? (
          <Button size="small" onClick={() => setDialog({ mode: 'create', request: item })}>
            <Plus size={14} />
            Create work
          </Button>
        ) : (
          <Button
            size="small"
            variant="ghost"
            onClick={() => setDialog({ mode: 'unassign', request: item })}
          >
            Unassign
          </Button>
        )}
      </div>
      <h3>
        <Link2 size={16} />
        Original event
      </h3>
      <button className="work-origin" onClick={() => setSource(true)}>
        <span>
          <SourceIcon value={event.source} />
          {sender(event, sample)}
          <small>
            {viewNames[event.source]} · {stamp(event.receivedAt)}
          </small>
          <ChevronRight size={14} />
        </span>
        <span className="work-excerpt">{excerpt(event, sample) || 'Attachment'}</span>
      </button>
      <h3>
        <History size={16} />
        Request history
      </h3>
      <ol className="work-history">
        {history.map(({ snapshot: r, note }) => (
          <li key={r.version}>
            <span className="work-code">v{r.version}</span>
            <details>
              <summary>{note}</summary>
              <p>
                {requestLabels[r.status]} · {r.workId === null ? 'Unassigned' : 'W-' + r.workId}
              </p>
              <p>{r.description}</p>
              {r.expectedResponse && <p>Expected response · {r.expectedResponse}</p>}
            </details>
            <time>{stamp(r.updatedAt)}</time>
          </li>
        ))}
      </ol>
      {source && <Detail message={event} sample={sample} onClose={() => setSource(false)} />}
      {dialog &&
        (dialog.mode === 'edit' ? (
          <RequestForm request={dialog.request} message={event} sample={sample} {...props} />
        ) : dialog.mode === 'create' ? (
          <WorkForm
            intakeProject={data.intakeProject}
            request={dialog.request}
            onClose={close}
            onSaved={openWork}
          />
        ) : (
          <AssignForm request={dialog.request} unassign={dialog.mode === 'unassign'} {...props} />
        ))}
    </article>
  )
}
