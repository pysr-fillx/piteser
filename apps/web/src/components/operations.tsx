import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowUp,
  Bot,
  Check,
  ChevronRight,
  CircleAlert,
  LockKeyhole,
  RefreshCw,
  Search,
  ShieldCheck,
  Wrench,
} from 'lucide-react'
import { createAuthorizer } from '@piteser/core/authorization'
import type { Operation, OperationResult, Overview } from '../../server/operations.ts'
import { sections, type Section } from '../sections.ts'
import { Button } from './ui/button.tsx'
import { PageTitle } from './page-title.tsx'
import { Permissions } from './permissions.tsx'
import { Automations } from './automations.tsx'
import { Catalog, Connections } from './catalog.tsx'
import { Reviews } from './reviews.tsx'
import './operations.css'

const key = ['operations']
async function request<T>(action?: Operation, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/operations', {
    headers: { 'x-piteser': 'messages', 'content-type': 'application/json' },
    method: action ? 'POST' : 'GET',
    ...(action && { body: JSON.stringify(action) }),
    ...(signal && { signal }),
    cache: 'no-store',
    redirect: 'error',
  })
  if (response.status === 401) window.location.reload()
  if (!response.ok)
    throw new Error(
      response.status === 409
        ? 'Another operation is running or the decision was already recorded. Refresh to check.'
        : response.status === 403
          ? 'This operation is unavailable for the current device or policy.'
          : 'Could not complete the operation. Check the host configuration and activity.',
    )
  return response.json()
}

type Props = {
  data: Overview
  perform: (input: Operation) => Promise<OperationResult>
  pending: boolean
}

function Investigator({ data, perform, pending }: Props) {
  const [prompt, setPrompt] = useState(data.sample ? 'Why did the staging deployment fail?' : '')
  const [report, setReport] = useState<Extract<OperationResult, { answer: string }>>()
  const check = createAuthorizer(data.policy)
  const tools = data.definitions.filter(
    (tool) =>
      tool.effect === 'read' &&
      check(
        { runId: 'preview', agentId: 'investigator', actorId: 'owner', audience: 'private' },
        tool,
      ).allowed,
  )
  const calls = data.calls.filter((c) => c.runId === report?.runId).reverse()
  const ready = data.model && !!tools.length
  return (
    <div className="ops-grid">
      <section className="min-w-0">
        <div className="op-flex">
          <span className="op-bot">
            <Bot size={22} />
          </span>
          <div>
            <h2>Deployment investigator</h2>
            <p className="text-muted">Private · Read-only</p>
          </div>
        </div>
        <form
          className="ask-box"
          onSubmit={async (event) => {
            event.preventDefault()
            if (!ready || pending || !prompt.trim()) return
            setReport(undefined)
            try {
              const result = await perform({ action: 'ask', prompt: prompt.trim() })
              if ('answer' in result) setReport(result)
            } catch {
              /* The workspace displays the operation error. */
            }
          }}
        >
          <textarea
            aria-label="Question"
            placeholder="Ask about a deployment or a captured conversation…"
            value={prompt}
            readOnly={data.sample}
            maxLength={4000}
            onChange={(e) => {
              setPrompt(e.target.value)
              setReport(undefined)
            }}
            disabled={pending}
          />
          <div className="op-flex justify-between">
            <span className="op-hint">
              <LockKeyhole size={13} />
              {data.sample ? 'Scripted demo' : 'Private model'}
            </span>
            <Button
              type="submit"
              variant="solid"
              size="small"
              disabled={pending || !ready || !prompt.trim()}
            >
              {pending ? 'Investigating…' : data.sample ? 'Run example' : 'Investigate'}
              <ArrowUp size={15} />
            </Button>
          </div>
        </form>
        {!ready && (
          <p className="text-muted">
            Configure the private model and grant the owner and investigator a shared read
            permission.
          </p>
        )}
        {report && (
          <div role="status" className="op-report">
            <div className="op-flex">
              <h2>Investigation</h2>
              <span className="op-quiet">
                {report.calls} tool {report.calls === 1 ? 'call' : 'calls'}
              </span>
            </div>
            <p>{report.answer}</p>
            <h3>Tool calls</h3>
            {calls.map((call) => (
              <div key={call.seq} className="op-call">
                <Status status={call.outcome} />
                <code>{call.tool}</code>
                <span>{call.resource?.id}</span>
              </div>
            ))}
          </div>
        )}
      </section>
      <aside>
        <div className="op-flex">
          <ShieldCheck size={16} />
          <h3>Available tools</h3>
          <span className="op-quiet">{tools.length}</span>
        </div>
        <p className="text-muted">Granted to both owner and investigator for private answers.</p>
        {tools.map((tool) => (
          <div className="op-scope" key={tool.name}>
            <Wrench size={13} />
            <div>
              <code>{tool.name}</code>
              <p>{tool.resource.id}</p>
            </div>
          </div>
        ))}
        <Link to="/operations" search={{ tab: 'access' }} className="op-hint text-accent mt-4">
          Inspect access
          <ChevronRight size={13} />
        </Link>
      </aside>
    </div>
  )
}

function Status({ status }: { status: string }) {
  const ok = status === 'allowed'
  return (
    <span className="op-outcome" data-ok={ok}>
      {ok ? <Check size={14} /> : <CircleAlert size={14} />}
      {ok ? 'Success' : status}
    </span>
  )
}

function Activity({ data }: { data: Overview }) {
  const [query, setQuery] = useState('')
  const calls = data.calls.filter((c) =>
    [c.tool, c.outcome, c.actorId, c.runId, c.resource?.id]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  )
  return (
    <>
      <div className="op-flex justify-between mb-4">
        <label className="op-filter">
          <Search size={15} />
          <input
            type="search"
            aria-label="Filter activity"
            placeholder="Find a tool, actor or run…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <span className="text-muted">
          {calls.length} of {data.calls.length} recent calls
        </span>
      </div>
      <div className="op-log">
        <div className="op-labels">
          <span>Tool and resource</span>
          <span>Caller</span>
          <span>Run</span>
          <span>Outcome</span>
          <span>Local time</span>
        </div>
        {calls.map((c) => (
          <details key={c.seq}>
            <summary>
              <div>
                <code>{c.tool}</code>
                <small>{c.resource?.id}</small>
              </div>
              <span className="capitalize">{c.actorId}</span>
              <code>{c.runId.slice(0, 8)}</code>
              <Status status={c.outcome} />
              <time>{new Date(c.at).toLocaleTimeString()}</time>
              <ChevronRight size={14} />
            </summary>
            <div className="op-more">
              Run {c.runId}
              <br />
              {c.agentId} · {c.audience} · {c.permission || 'Unknown permission'} ·{' '}
              {new Date(c.at).toLocaleString()}
            </div>
          </details>
        ))}
        {!calls.length && (
          <p className="text-muted py-8">
            {data.calls.length
              ? 'No matching calls.'
              : 'Tool activity will appear here after an investigation or test.'}
          </p>
        )}
      </div>
    </>
  )
}

function Content({ active, ...props }: Props & { active: Section }) {
  const { data } = props
  switch (active) {
    case 'agents':
      return <Investigator {...props} />
    case 'access':
      return <Permissions policy={data.policy} definitions={data.definitions} />
    case 'automations':
      return <Automations events={data.events} rules={data.rules} />
    case 'activity':
      return <Activity data={data} />
    case 'tools':
      return <Catalog {...props} />
    case 'connections':
      return <Connections data={data} />
    case 'approvals':
      return <Reviews {...props} />
  }
}

export function Operations({ active }: { active: Section }) {
  const client = useQueryClient()
  const overview = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => request<Overview | { disabled: true }>(undefined, signal),
    retry: false,
    gcTime: 0,
  })
  const mutation = useMutation({
    mutationFn: (body: Operation) => request<OperationResult>(body),
    retry: false,
    gcTime: 0,
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  })
  const data = overview.data
  const enabled = data && !('disabled' in data)
  return (
    <div className="workspace ops">
      <header className="page-head">
        <PageTitle title={sections[active].title} sample={!!(enabled && data.sample)} />
        <Button
          size="icon"
          aria-label="Refresh operations"
          title="Refresh"
          disabled={overview.isFetching || mutation.isPending}
          onClick={() => {
            mutation.reset()
            void overview.refetch()
          }}
        >
          <RefreshCw size={15} />
        </Button>
      </header>
      {overview.isPending ? (
        <p>Loading…</p>
      ) : overview.isError ? (
        <p role="alert">Could not load operations. Check the private host configuration.</p>
      ) : enabled ? (
        <>
          {mutation.isError && (
            <p className="op-error" role="alert">
              {mutation.error.message}
            </p>
          )}
          <Content
            active={active}
            data={data}
            perform={mutation.mutateAsync}
            pending={mutation.isPending}
          />
        </>
      ) : (
        <section className="op-off">
          <LockKeyhole size={22} />
          <h2>Agent tools are off</h2>
          <p>
            Use the paired workspace with a private tools.json configuration and PITESER_TOOLS=on on
            the host. For an offline walkthrough with sample data, run <code>npm run demo:web</code>
            .
          </p>
        </section>
      )}
    </div>
  )
}
