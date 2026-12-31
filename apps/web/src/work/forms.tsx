import { useState, type FormEvent } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Link2, Plus, Search } from 'lucide-react'
import {
  definition,
  priority,
  reference,
  sourceRole,
  type Work,
  type WorkStatus,
} from '@piteser/core/work'
import type { Request } from '@piteser/core/request'
import {
  Actions,
  field,
  suggestion,
  ExpectedResponse,
  WorkPicker,
  type DialogProps,
} from './form-parts.tsx'
import { RequestForm } from './request-forms.tsx'
import { viewNames, type Receipt } from '../../contract.ts'
import type { WorkRow } from '../../work-contract.ts'
import { useEvents } from '../data.ts'
import { Button } from '../components/ui/button.tsx'
import { Panel } from '../components/ui/controls.tsx'
import { SourceIcon } from '../components/workspace-sidebar.tsx'
import type { Names } from '../components/message-format.ts'
import { sender } from '../components/message-parts.tsx'
import { useSaveWork, useWorkList, useRequestList } from './data.ts'
import { excerpt, requestLabels, stamp } from './parts.tsx'

export function WorkForm({
  item,
  request,
  intakeProject,
  message,
  sample,
  onClose,
  onSaved,
}: DialogProps & {
  item?: Work
  message?: Receipt
  request?: Request
  intakeProject?: string | undefined
}) {
  const save = useSaveWork(onSaved)
  const [issue, setIssue] = useState('')
  const initial = item?.definition
  const hint = message ? suggestion(message, sample) : (request?.description ?? '')
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (save.isPending) return
    const data = new FormData(event.currentTarget)
    const from = field(data, 'from'),
      to = field(data, 'to')
    const parsed = definition.safeParse({
      title: field(data, 'title'),
      objective: field(data, 'objective'),
      priority: field(data, 'priority'),
      owner: field(data, 'owner') || undefined,
      project: field(data, 'project') || undefined,
      period: from || to ? { from, to } : undefined,
      acceptanceCriteria: field(data, 'criteria')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean),
    })
    if (!parsed.success) {
      const p = parsed.error.issues[0]?.path[0]
      setIssue(
        p === 'period'
          ? 'Choose a start and end date in order.'
          : p === 'acceptanceCriteria'
            ? 'Add 1–12 criteria, up to 500 characters each.'
            : 'Enter a title and objective.',
      )
      return
    }
    setIssue('')
    if (item)
      save.mutate({ action: 'edit', id: item.id, version: item.version, definition: parsed.data })
    else if (request)
      save.mutate({
        action: 'fromRequest',
        requestId: request.id,
        requestVersion: request.version,
        definition: parsed.data,
      })
    else
      save.mutate({
        action: 'create',
        definition: parsed.data,
        origin: message && reference(message),
        request: message ? field(data, 'request') : parsed.data.title,
        expectedResponse: field(data, 'expectedResponse') || undefined,
      })
  }
  return (
    <Panel title={item ? 'Edit work' : 'Create work'} onClose={onClose}>
      <form className="work-form" onSubmit={submit}>
        {message && (
          <label>
            Original request · {viewNames[message.source]}
            <textarea name="request" required maxLength={1000} defaultValue={hint} rows={2} />
          </label>
        )}
        {request && (
          <p>
            R-{request.id} · {request.description}
          </p>
        )}
        <label>
          Title
          <input
            name="title"
            required
            maxLength={180}
            defaultValue={initial?.title ?? hint.split('\n')[0]?.slice(0, 180).toWellFormed()}
            placeholder="What needs to happen?"
          />
        </label>
        <label>
          Objective
          <textarea
            name="objective"
            rows={2}
            maxLength={4000}
            required
            defaultValue={initial?.objective ?? hint}
            placeholder="Describe the intended outcome"
          />
        </label>
        <label>
          Completion criteria
          <textarea
            name="criteria"
            rows={2}
            required
            maxLength={6011}
            defaultValue={initial?.acceptanceCriteria.join('\n')}
            placeholder="One check per line"
          />
        </label>
        <div className="work-pair">
          <label>
            Priority
            <select name="priority" defaultValue={initial?.priority ?? 'normal'}>
              {priority.options.map((p) => (
                <option key={p} value={p}>
                  {p[0]!.toUpperCase() + p.slice(1)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Project
            <input
              name="project"
              placeholder="Optional"
              maxLength={80}
              defaultValue={initial?.project ?? intakeProject}
            />
          </label>
        </div>
        {intakeProject && (
          <p>
            Intake suggested this project. Check it before creating Work. Enabled projects may start
            an automatic Run.
          </p>
        )}
        <details open={!!initial?.owner || !!initial?.period}>
          <summary>Owner and reporting period</summary>
          <label>
            Owner
            <input
              name="owner"
              maxLength={80}
              placeholder="Optional"
              defaultValue={initial?.owner}
            />
          </label>
          <div className="work-pair">
            <label>
              From
              <input name="from" type="date" defaultValue={initial?.period?.from} />
            </label>
            <label>
              To
              <input name="to" type="date" defaultValue={initial?.period?.to} />
            </label>
          </div>
        </details>
        {!item && !request && <ExpectedResponse />}
        {!message && !item && !request && (
          <p>Creates a manual event with this title. No messages will be sent.</p>
        )}
        {issue && <p role="alert">{issue}</p>}
        <Actions save={save} label={item ? 'Save changes' : 'Create work'} onClose={onClose} />
      </form>
    </Panel>
  )
}

export function StatusForm({
  item,
  status,
  onSaved,
  onClose,
}: DialogProps & {
  item: Work
  status: Extract<WorkStatus, 'waiting' | 'cancelled' | 'completed'>
}) {
  const save = useSaveWork(onSaved)
  const title = {
    waiting: 'Mark as waiting',
    cancelled: 'Cancel work',
    completed: 'Complete work',
  }[status]
  return (
    <Panel title={title} onClose={onClose}>
      <form
        className="work-form"
        onSubmit={(event) => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          save.mutate({
            action: 'transition',
            id: item.id,
            version: item.version,
            state:
              status === 'completed'
                ? { status, summary: field(data, 'summary'), evidence: field(data, 'evidence') }
                : { status, reason: field(data, 'reason') },
          })
        }}
      >
        <strong>{item.definition.title}</strong>
        {status === 'completed' ? (
          <>
            <ul className="work-checks">
              {item.definition.acceptanceCriteria.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
            <label>
              Result
              <textarea name="summary" rows={3} required maxLength={4000} />
            </label>
            <label>
              Evidence
              <textarea
                name="evidence"
                rows={2}
                required
                maxLength={2000}
                placeholder="What verified these criteria?"
              />
            </label>
          </>
        ) : (
          <label>
            {status === 'waiting' ? 'What are you waiting for?' : 'Reason for cancelling'}
            <textarea name="reason" required rows={3} maxLength={1000} />
          </label>
        )}
        <p>Linked requests keep their own status. No messages will be sent.</p>
        <Actions save={save} label={title} onClose={onClose} />
      </form>
    </Panel>
  )
}

type Target = Pick<WorkRow, 'id' | 'version' | 'title'>
export function LinkForm({
  message,
  sample,
  target,
  initialRole = 'request',
  onClose,
  onSaved,
}: DialogProps & {
  message?: Receipt
  target?: Target
  initialRole?: (typeof sourceRole.options)[number]
}) {
  const [q, setQ] = useState('')
  const [source, setSource] = useState(message)
  const [row, setRow] = useState(target)
  const [role, setRole] = useState(initialRole)
  const save = useSaveWork(onSaved)
  const feed = useEvents({ source: 'all', kind: 'all', q }, 0, !source)
  const label = message ? 'Link to work' : 'Link source'
  return (
    <Panel title={label} onClose={onClose}>
      <form
        className="work-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!source || !row || save.isPending) return
          const data = new FormData(event.currentTarget)
          save.mutate({
            action: 'link',
            id: row.id,
            version: row.version,
            origin: reference(source),
            link:
              role === 'request'
                ? {
                    role,
                    description: field(data, 'request'),
                    expectedResponse: field(data, 'expectedResponse') || undefined,
                  }
                : { role },
          })
        }}
      >
        {row && (
          <strong>
            W-{row.id} · {row.title}
          </strong>
        )}
        {source && <EventOption event={source} sample={sample} />}
        {row && source ? (
          <>
            <button
              type="button"
              className="work-text"
              onClick={() => (message ? setRow(undefined) : setSource(undefined))}
            >
              Choose another {message ? 'item' : 'event'}
            </button>
            <label>
              Link as
              <select value={role} onChange={(e) => setRole(sourceRole.parse(e.target.value))}>
                {sourceRole.options.map((r) => (
                  <option key={r} value={r}>
                    {r[0]!.toUpperCase() + r.slice(1)}
                  </option>
                ))}
              </select>
            </label>
            {role === 'request' ? (
              <>
                {' '}
                <label>
                  Request
                  <textarea
                    required
                    maxLength={1000}
                    name="request"
                    rows={3}
                    defaultValue={suggestion(source, sample)}
                  />
                </label>
                <ExpectedResponse />
              </>
            ) : (
              <p>This adds a source without creating a request.</p>
            )}
            <Actions save={save} label={label} onClose={onClose} />
          </>
        ) : message ? (
          <WorkPicker onChoose={setRow} />
        ) : (
          <>
            <label className="search">
              <Search size={15} />
              <input
                type="search"
                aria-label="Find an event"
                maxLength={200}
                placeholder="Search the journal"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </label>
            <div className="work-options">
              {feed.data?.pages
                .flatMap((p) => p.messages)
                .map((m) => (
                  <button key={m.seq} type="button" onClick={() => setSource(m)}>
                    <SourceIcon value={m.source} />
                    <EventOption event={m} sample={sample} />
                  </button>
                ))}
              {feed.isError ? (
                <p role="alert">Couldn’t load results.</p>
              ) : feed.isPending ? (
                <p>Loading…</p>
              ) : (
                !feed.data?.pages[0]?.messages.length && <p>No matching events.</p>
              )}
              {feed.hasNextPage && (
                <Button type="button" onClick={() => void feed.fetchNextPage()}>
                  Load more
                </Button>
              )}
            </div>
          </>
        )}
      </form>
    </Panel>
  )
}

function EventOption({ event, sample }: { event: Receipt; sample: Names }) {
  return (
    <span className="work-option">
      <small>
        {sender(event, sample)} · {viewNames[event.source]} · {stamp(event.receivedAt)}
      </small>
      <span className="work-excerpt">{excerpt(event, sample) || 'Attachment'}</span>
    </span>
  )
}

export function EventWork({
  message,
  sample,
  onClose,
}: {
  message: Receipt
  sample: Names
  onClose: () => void
}) {
  const navigate = useNavigate()
  const [mode, setMode] = useState<'create' | 'link' | 'request'>()
  const links = useWorkList('all', '', message.seq)
  const requests = useRequestList('all', '', message.seq)
  function openRequest(id: number) {
    onClose()
    void navigate({ to: '/work', search: { view: 'requests', id } })
  }
  function open(id: number) {
    onClose()
    void navigate({ to: '/work', search: { id } })
  }
  const props = { message, sample, onSaved: open, onClose: () => setMode(undefined) }
  return (
    <section className="event-work">
      <h3>Work and requests</h3>
      {links.isError && <p role="alert">Couldn’t load linked work.</p>}
      {links.data?.pages
        .flatMap((p) => p.rows)
        .map((r) => (
          <button key={r.id} className="work-text" onClick={() => open(r.id)}>
            W-{r.id} · {r.title}
          </button>
        ))}
      {links.hasNextPage && (
        <button className="work-text" onClick={() => void links.fetchNextPage()}>
          Load more
        </button>
      )}
      {requests.isError && <p role="alert">Couldn’t load requests.</p>}
      {requests.data?.pages
        .flatMap((p) => p.rows)
        .map((r) => (
          <button key={r.id} className="work-text" onClick={() => openRequest(r.id)}>
            R-{r.id} · {r.description} · {requestLabels[r.status]}
          </button>
        ))}
      {requests.hasNextPage && (
        <button className="work-text" onClick={() => void requests.fetchNextPage()}>
          More requests
        </button>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="small" onClick={() => setMode('request')}>
          New request
        </Button>
        <Button size="small" onClick={() => setMode('create')}>
          <Plus size={14} />
          Create work
        </Button>
        <Button size="small" onClick={() => setMode('link')}>
          <Link2 size={14} />
          Link to work
        </Button>
      </div>
      {mode === 'request' && (
        <RequestForm
          message={message}
          sample={sample}
          onClose={props.onClose}
          onSaved={openRequest}
        />
      )}
      {mode === 'create' && <WorkForm {...props} />}
      {mode === 'link' && <LinkForm {...props} />}
    </section>
  )
}
