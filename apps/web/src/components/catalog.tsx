import { useState } from 'react'
import {
  Check,
  ChevronRight,
  CircleSlash,
  ListFilter,
  LockKeyhole,
  Play,
  Search,
  Send,
  X,
} from 'lucide-react'
import { z } from 'zod'
import { createAuthorizer } from '@piteser/core/authorization'
import type { Decision, Integration, ToolDefinition, ToolResult } from '@piteser/core/tools'
import github from '@lobehub/icons-static-svg/icons/github.svg'
import aws from '@lobehub/icons-static-svg/icons/aws-color.svg'
import type { Operation, OperationResult, Overview } from '../../server/operations.ts'
import slack from '../slack.png'
import { Button } from './ui/button.tsx'
import { Choice, Panel } from './ui/controls.tsx'
import './catalog.css'

type Props = {
  data: Overview
  perform: (input: Operation) => Promise<OperationResult>
  pending: boolean
}

const marks = { slack, github, aws }
const platforms = { slack: 'Slack', telegram: 'Telegram', github: 'GitHub', aws: 'AWS' }
const titles = new Map([
  ['slack_read_thread', 'Read thread'],
  ['slack_search', 'Search messages'],
  ['telegram_read_thread', 'Read thread'],
  ['telegram_search', 'Search messages'],
  ['github_runs', 'Workflow runs'],
  ['github_failed_jobs', 'Failed jobs'],
  ['github_checks', 'Commit checks'],
  ['github_retry_failed', 'Retry failed jobs'],
  ['aws_service_events', 'Service events'],
  ['aws_logs', 'CloudWatch logs'],
])
const context = {
  actorId: 'owner',
  agentId: 'investigator',
  audience: 'private',
  runId: 'preview',
} as const

function Mark({ source }: { source: Integration }) {
  return source === 'telegram' ? (
    <Send size={17} className="text-sky-500" />
  ) : (
    <img
      className="size-[18px] shrink-0 object-contain"
      data-mark={source}
      src={marks[source]}
      alt=""
    />
  )
}

function Access({ allowed }: { allowed: boolean }) {
  return (
    <span className="catalog-access" data-allowed={allowed}>
      {allowed ? <Check size={13} /> : <CircleSlash size={13} />}
      {allowed ? 'Allowed' : 'Denied'}
    </span>
  )
}

function parameters(name: string, text: string) {
  const value = text.trim()
  switch (name) {
    case 'github_failed_jobs': {
      const runId = Number(value)
      return {
        label: 'Workflow run ID',
        placeholder: 'Enter a positive run ID',
        input: /^[1-9]\d*$/.test(value) && Number.isSafeInteger(runId) ? { runId } : null,
      }
    }
    case 'github_checks':
      return {
        label: 'Commit SHA',
        placeholder: '40 hexadecimal characters',
        input: /^[a-f0-9]{40}$/i.test(value) ? { sha: value } : null,
      }
    case 'slack_search':
    case 'telegram_search':
      return {
        label: 'Search text',
        placeholder: '1–100 characters',
        input: value && value.length <= 100 ? { query: value } : null,
      }
    default:
      return { input: {} }
  }
}

const runList = z.object({
  runs: z.array(
    z.object({
      name: z.string(),
      id: z.number(),
      run_attempt: z.number(),
      status: z.string(),
      conclusion: z.string().nullable(),
    }),
  ),
  truncated: z.boolean(),
})
const errors = {
  denied: 'The current policy denies this read.',
  failed: 'Read failed. Check the connection and provider permissions.',
  invalid: 'Check the input and run the test again.',
  cancelled: 'Test cancelled.',
  'approval-required': 'This operation requires approval.',
}

function Result({ result }: { result: ToolResult }) {
  if (!result.ok)
    return (
      <p role="alert" className="mt-4 notice">
        {errors[result.error]}
      </p>
    )
  const runs = runList.safeParse(result.value)
  const json = <pre>{JSON.stringify(result.value, null, 2)}</pre>
  return (
    <section aria-label="Tool result" className="catalog-result">
      <h3 role="status">
        <Check size={15} /> Read succeeded
      </h3>
      {runs.success ? (
        <>
          {runs.data.runs.length === 0 && <p>No workflow runs found.</p>}
          {runs.data.runs.map((run) => (
            <div key={run.id} className="catalog-run">
              <div>
                <strong>{run.name}</strong>
                <div className="text-xs text-muted">
                  #{run.id} · Attempt {run.run_attempt}
                </div>
              </div>
              <span data-outcome={run.conclusion}>{run.conclusion ?? run.status}</span>
            </div>
          ))}
          {runs.data.truncated && <p className="text-muted">Showing the first page.</p>}
          <details>
            <summary>View JSON</summary>
            {json}
          </details>
        </>
      ) : (
        json
      )}
    </section>
  )
}

function Inspect({
  tool,
  access,
  perform,
  pending,
  sample,
}: Pick<Props, 'perform' | 'pending'> & {
  tool: ToolDefinition
  access: Decision
  sample: boolean
}) {
  const [text, setText] = useState('')
  const [result, setResult] = useState<ToolResult>()
  const { connection, id } = tool.resource
  const { label, placeholder, input } = parameters(tool.name, text)
  async function test() {
    if (pending || !input || !access.allowed || tool.effect !== 'read') return
    setResult(undefined)
    try {
      const response = await perform({ action: 'read', name: tool.name, input })
      if ('ok' in response) setResult(response)
    } catch {
      setResult({ ok: false, error: 'failed' })
    }
  }
  return (
    <div className="catalog-inspect">
      <div className="flex items-center gap-2">
        <Mark source={connection.integration} />
        <code>{tool.name}</code>
        <Access allowed={access.allowed} />
      </div>
      <p className="my-3 text-muted">{tool.description}</p>
      <dl>
        <dt>Connection</dt>
        <dd>
          {platforms[connection.integration]} · {connection.id}
        </dd>
        <dt>Resource</dt>
        <dd>
          <code>{id}</code>
        </dd>
        <dt>Permission</dt>
        <dd>
          <code>{tool.permission}</code>
        </dd>
        <dt>Run as</dt>
        <dd>Owner · Investigator · Private</dd>
      </dl>
      {!access.allowed ? (
        <p className="mt-4 flex gap-2 items-center text-muted">
          <LockKeyhole size={15} />
          {access.reason}
        </p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void test()
          }}
        >
          {label && (
            <label>
              {label}
              <input
                value={text}
                aria-label={label}
                aria-invalid={text.length > 0 && !input}
                autoComplete="off"
                placeholder={placeholder}
                inputMode={tool.name === 'github_failed_jobs' ? 'numeric' : 'text'}
                disabled={pending}
                onChange={(event) => {
                  setResult(undefined)
                  setText(event.target.value)
                }}
              />
              {text.length > 0 && !input && (
                <span className="text-muted text-xs">{placeholder}</span>
              )}
            </label>
          )}
          <div className="flex items-center justify-between gap-3">
            <p className="text-muted text-xs">
              {sample ? 'Uses sample data.' : 'Reads the configured resource.'} No model call.
            </p>
            <Button type="submit" size="small" variant="solid" disabled={pending || !input}>
              <Play size={13} /> {pending ? 'Running…' : 'Run test'}
            </Button>
          </div>
          {result && <Result result={result} />}
        </form>
      )}
    </div>
  )
}

export function Catalog({ data, perform, pending }: Props) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [selected, setSelected] = useState<string>()
  const authorize = createAuthorizer(data.policy)
  const tools = data.definitions.filter((tool) => tool.effect === 'read')
  const services = new Set(tools.map((tool) => tool.resource.connection.integration))
  const choices = [
    { value: 'all', label: 'All integrations' },
    ...Array.from(services, (value) => ({ value, label: platforms[value] })),
  ]
  const current = tools.find((tool) => tool.name === selected)
  const visible = tools.filter(({ name, resource, permission, description }) => {
    const { integration, id } = resource.connection
    return (
      (filter === 'all' || integration === filter) &&
      [name, titles.get(name), platforms[integration], resource.id, id, permission, description]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase())
    )
  })
  return (
    <div className="catalog">
      <div className="log-controls">
        <div className="search">
          <Search size={15} />
          <input
            type="search"
            aria-label="Search tools"
            placeholder="Search tools"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button aria-label="Clear search" onClick={() => setQuery('')}>
              <X size={14} />
            </button>
          )}
        </div>
        <Choice
          label="Integration"
          value={filter}
          choices={choices}
          onChange={setFilter}
          icon={<ListFilter size={14} />}
        />
      </div>
      <div className="messages-panel">
        {visible.length ? (
          <>
            <div className="catalog-line catalog-labels" aria-hidden="true">
              <span>Tool</span>
              <span>Integration</span>
              <span>Resource</span>
              <span>Access</span>
            </div>
            {visible.map((tool) => {
              const { integration } = tool.resource.connection
              return (
                <button
                  key={tool.name}
                  className="catalog-line"
                  aria-label={'Inspect ' + tool.name}
                  aria-haspopup="dialog"
                  onClick={() => setSelected(tool.name)}
                >
                  <span className="catalog-name">
                    <strong>{titles.get(tool.name) ?? tool.name}</strong>
                    <code>{tool.name}</code>
                  </span>
                  <span className="catalog-source">
                    <Mark source={integration} />
                    {platforms[integration]}
                  </span>
                  <code className="catalog-target">{tool.resource.id}</code>
                  <Access allowed={authorize(context, tool).allowed} />
                  <ChevronRight size={15} className="text-muted" />
                </button>
              )
            })}
          </>
        ) : (
          <div className="empty-list">
            {tools.length ? (
              <>
                <strong>No matching tools</strong>
                <Button
                  size="small"
                  onClick={() => {
                    setQuery('')
                    setFilter('all')
                  }}
                >
                  Clear filters
                </Button>
              </>
            ) : (
              <p>
                Configure read tools in <code>tools.json</code>.
              </p>
            )}
          </div>
        )}
      </div>
      <div className="catalog-count">
        <span role="status">
          {visible.length} of {tools.length} read tools
        </span>
        <span>
          <LockKeyhole size={13} /> Owner · Investigator · Private
        </span>
      </div>
      {current && (
        <Panel
          drawer
          title={titles.get(current.name) ?? current.name}
          onClose={() => setSelected(undefined)}
        >
          <Inspect
            key={JSON.stringify([current.name, current.resource])}
            tool={current}
            access={authorize(context, current)}
            perform={perform}
            pending={pending}
            sample={data.sample}
          />
        </Panel>
      )}
    </div>
  )
}

export function Connections({ data }: Pick<Props, 'data'>) {
  const groups = Map.groupBy(data.definitions, ({ resource: { connection } }) =>
    JSON.stringify([connection.integration, connection.id]),
  )
  return (
    <div className="catalog">
      <p className="text-muted mb-4">
        {data.sample
          ? 'These sample connections use simulated data. No services are contacted.'
          : 'These targets come from tools.json. Opening this list does not verify provider access.'}
      </p>
      <div className="catalog-connections">
        {Array.from(groups, ([key, tools]) => {
          const { integration, id } = tools[0]!.resource.connection
          const resources = Map.groupBy(tools, (tool) => tool.resource.id)
          return (
            <section className="messages-panel" key={key}>
              <div className="catalog-connection-head">
                <Mark source={integration} />
                <div>
                  <h2>{platforms[integration]}</h2>
                  <code>{id}</code>
                </div>
                <span>Configured</span>
              </div>
              {Array.from(resources, ([target, group]) => (
                <div className="catalog-scope" key={target}>
                  <code>{target}</code>
                  <ul>
                    {group.map((tool) => (
                      <li key={tool.name} title={tool.name}>
                        {titles.get(tool.name) ?? tool.name}
                        {tool.effect === 'write' && ' · Approval required'}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          )
        })}
      </div>
      {!groups.size && <p className="text-muted">No integrations configured.</p>}
    </div>
  )
}
