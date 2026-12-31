import { useState } from 'react'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { Tabs } from '@base-ui/react/tabs'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowUp,
  Bot,
  Check,
  ChevronRight,
  CircleAlert,
  GitBranch,
  MessagesSquare,
  LockKeyhole,
  RefreshCw,
  Search,
  ShieldCheck,
  Wrench,
} from 'lucide-react'
import { createAuthorizer } from '@piteser/core/authorization'
import { agent, agents, type Agent } from '../../agents.ts'
import type { ToolDefinition } from '@piteser/core/tools'
import { Mark, platforms, titles } from './tool-labels.tsx'
import { Directory } from './directory.tsx'
import type { Operation, OperationResult, Overview } from '../../server/operations.ts'
import { sections, type Section } from '../sections.ts'
import { Button } from './ui/button.tsx'
import { PageTitle } from './page-title.tsx'
import { Permissions } from './permissions.tsx'
import { Automations } from './automations.tsx'
import { Catalog, Connections } from './catalog.tsx'
import { Reviews } from './reviews.tsx'
import { PersonalConnection } from '../personal/connection.tsx'
import { SlackConnection } from '../slack-personal/connection.tsx'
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

const icons = { investigator: Bot, workflow: GitBranch, thread: MessagesSquare }

function Agents({
  selected,
  refresh,
  fetching,
  running,
  error,
  ...props
}: Props & {
  selected: Agent
  refresh: () => void
  error: string | undefined
  fetching: boolean
  running: Agent | undefined
}) {
  const navigate = useNavigate({ from: '/operations' })
  const { data } = props
  const check = createAuthorizer(data.policy)
  const entries = agent.options
    .filter((id) => data.policy.principals.some((p) => p.kind === 'agent' && p.id === id))
    .map((id) => {
      const Icon = icons[id]
      const tools = data.definitions.filter(
        (tool) =>
          tool.effect === 'read' &&
          check({ runId: 'preview', agentId: id, actorId: 'owner', audience: 'private' }, tool)
            .allowed,
      )
      return {
        id,
        name: agents[id].name,
        icon: (
          <span className="agent-icon" data-agent={id}>
            <Icon size={17} />
          </span>
        ),
        detail: tools.length + (tools.length === 1 ? ' read tool' : ' read tools'),
        tools,
      }
    })
  return (
    <Directory
      title="Agents"
      label="Agent list"
      sample={data.sample}
      entries={entries}
      selected={selected}
      select={(id) =>
        void navigate({ search: { tab: 'agents', agent: id }, replace: true, resetScroll: false })
      }
      refresh={
        <Button
          size="small"
          variant="ghost"
          className="directory-refresh"
          aria-label="Refresh operations"
          title="Refresh agents"
          disabled={props.pending || fetching}
          onClick={refresh}
        >
          <RefreshCw size={14} />
          <span>Refresh agents</span>
        </Button>
      }
    >
      <div className="agent-body">
        <div className="workspace ops">
          {error && (
            <p role="alert" className="op-error">
              {error}
            </p>
          )}
          {entries.map(({ id, tools }) => (
            <Tabs.Panel key={id} value={id} keepMounted hidden={id !== selected}>
              <Investigator {...props} id={id} tools={tools} running={id === running} />
            </Tabs.Panel>
          ))}
        </div>
      </div>
    </Directory>
  )
}

function Investigator({
  data,
  perform,
  pending,
  id,
  tools,
  running,
}: Props & { id: Agent; tools: ToolDefinition[]; running: boolean }) {
  const Icon = icons[id]
  const [prompt, setPrompt] = useState(data.sample ? agents[id].question : '')
  const [report, setReport] = useState<Extract<OperationResult, { answer: string }>>()
  const calls = data.calls.filter((c) => c.runId === report?.runId).reverse()
  const ready = data.model && !!tools.length
  const groups = Map.groupBy(tools, (tool) => tool.resource.connection.integration)
  return (
    <div className="ops-grid">
      <section className="min-w-0">
        <div className="op-flex">
          <span className="agent-icon" data-agent={id}>
            <Icon size={22} />
          </span>
          <div>
            <h2>{agents[id].name}</h2>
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
              const result = await perform(
                id === 'investigator'
                  ? { action: 'ask', prompt: prompt.trim() }
                  : { action: 'example', profile: id },
              )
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
              {running ? 'Investigating…' : data.sample ? 'Run example' : 'Investigate'}
              <ArrowUp size={15} />
            </Button>
          </div>
        </form>
        {!ready && (
          <p className="text-muted">
            Configure the private model and grant the owner and agent a shared read permission.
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
                {call.resource ? (
                  <Mark source={call.resource.connection.integration} />
                ) : (
                  <Wrench size={16} />
                )}
                <div>
                  <span title={call.tool}>{titles.get(call.tool) ?? call.tool}</span>
                  <small>{call.resource?.id}</small>
                </div>
                <Status status={call.outcome} />
              </div>
            ))}
          </div>
        )}
      </section>
      <aside className="agent-tools" aria-label="Available tools">
        <h3>
          Available tools <span className="op-quiet">{tools.length}</span>
        </h3>
        <p className="text-muted">
          {tools.length
            ? 'You and this agent both have read access.'
            : 'No shared read permissions.'}
        </p>
        {Array.from(groups, ([source, items]) => (
          <section key={source} aria-label={platforms[source]}>
            <h4>
              <Mark source={source} />
              {platforms[source]}
            </h4>
            {items.map((tool) => (
              <details key={tool.name}>
                <summary>
                  {titles.get(tool.name) ?? tool.name}
                  <ChevronRight size={14} />
                </summary>
                <div>
                  <code>{tool.name}</code>
                  <p>{tool.description}</p>
                  <span>Resource</span>
                  <code>{tool.resource.id}</code>
                </div>
              </details>
            ))}
          </section>
        ))}
        {id === 'investigator' && (
          <Link to="/" search={{ source: 'personal' }} className="op-hint mt-4">
            <MessagesSquare size={15} />
            Ask with Telegram context
            <ChevronRight size={14} className="ml-auto" />
          </Link>
        )}
        <Link to="/operations" search={{ tab: 'access', agent: id }} className="op-hint mt-4">
          <ShieldCheck size={15} />
          Inspect access
          <ChevronRight size={14} className="ml-auto" />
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

function Content({
  active,
  selected,
  ...props
}: Props & { active: Exclude<Section, 'agents'>; selected: Agent }) {
  const { data } = props
  switch (active) {
    case 'access':
      return <Permissions policy={data.policy} definitions={data.definitions} agentId={selected} />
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
  const { agent: requested } = useSearch({ from: '/operations' })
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
  const selected =
    enabled &&
    requested &&
    data.policy.principals.some((p) => p.kind === 'agent' && p.id === requested)
      ? requested
      : 'investigator'
  const refresh = () => {
    mutation.reset()
    void overview.refetch()
  }
  if (active === 'agents' && enabled && !overview.isError) {
    const action = mutation.variables
    const requestAgent =
      action?.action === 'ask'
        ? 'investigator'
        : action?.action === 'example'
          ? action.profile
          : undefined
    return (
      <Agents
        data={data}
        perform={mutation.mutateAsync}
        pending={mutation.isPending}
        selected={selected}
        refresh={refresh}
        fetching={overview.isFetching}
        running={mutation.isPending ? requestAgent : undefined}
        error={requestAgent === selected ? mutation.error?.message : undefined}
      />
    )
  }
  return (
    <div className="workspace ops">
      <header className="page-head">
        <PageTitle title={sections[active].title} sample={!!(enabled && data.sample)} />
        <Button
          size="icon"
          aria-label="Refresh operations"
          title="Refresh"
          disabled={overview.isFetching || mutation.isPending}
          onClick={refresh}
        >
          <RefreshCw size={15} />
        </Button>
      </header>
      {(active === 'access' || active === 'connections') && (
        <>
          <SlackConnection />
          <PersonalConnection access={active === 'access'} />
        </>
      )}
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
          {active !== 'agents' && (
            <Content
              active={active}
              selected={selected}
              data={data}
              perform={mutation.mutateAsync}
              pending={mutation.isPending}
            />
          )}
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
