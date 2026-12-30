import { useEffect, useState } from 'react'
import { Tabs } from '@base-ui/react/tabs'
import { useNavigate, useSearch } from '@tanstack/react-router'
import codexIcon from '@lobehub/icons-static-svg/icons/codex-color.svg'
import claudeIcon from '@lobehub/icons-static-svg/icons/claude-color.svg'
import { Check, Copy, RefreshCw } from 'lucide-react'
import type { Availability } from '../../contract.ts'
import { useProviders } from '../data.ts'
import { PageTitle } from './page-title.tsx'
import { Button, cn } from './ui/button.tsx'

const providers = [
  {
    id: 'codex',
    name: 'Codex',
    client: 'Codex CLI',
    icon: codexIcon,
    command: 'codex',
    check: 'codex login status',
  },
  {
    id: 'eopay',
    name: 'pool.eopay.xyz',
    client: 'Claude Code',
    icon: claudeIcon,
    command: 'claudeo',
    check: 'claudeo auth status --json',
  },
] as const

type Provider = (typeof providers)[number]
const labels = {
  available: 'Available',
  missing: 'Command missing',
  setup: 'Setup required',
  timeout: 'Timed out',
  unknown: 'Couldn’t verify',
  pending: 'Checking…',
}
type Status = Availability | 'pending'

function CheckedAt({ time }: { time: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  const minutes = Math.floor((now - time) / 60_000)
  const age =
    minutes < 1 ? 'just now' : minutes < 60 ? minutes + 'm ago' : Math.floor(minutes / 60) + 'h ago'
  return <span>Checked {age}</span>
}

function Command({ text }: { text: string }) {
  const [feedback, setFeedback] = useState('')
  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(''), 2000)
    return () => clearTimeout(timer)
  }, [feedback])
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setFeedback('Copied')
    } catch {
      setFeedback('Select the command to copy it manually.')
    }
  }
  return (
    <div className="provider-command">
      <code>{text}</code>
      <Button
        size="icon"
        variant="ghost"
        aria-label={'Copy ' + text}
        title="Copy command"
        onClick={copy}
      >
        {feedback === 'Copied' ? <Check size={14} /> : <Copy size={14} />}
      </Button>
      <span role="status" className={feedback === 'Copied' ? 'sr-only' : 'text-xs text-muted'}>
        {feedback}
      </span>
    </div>
  )
}

function ProviderIcon({ provider }: { provider: Provider }) {
  return <img className="size-5 shrink-0" src={provider.icon} alt="" />
}

function ProviderDetails({
  provider,
  status,
  sample,
}: {
  provider: Provider
  status: Status
  sample: boolean
}) {
  const { name, client, command, check } = provider
  return (
    <Tabs.Panel value={provider.id} className="provider-detail">
      <section>
        <h2>
          <ProviderIcon provider={provider} />
          {name}
        </h2>
        <dl className="settings-group">
          <div className="provider-status-row">
            <dt>
              Status
              <span className="mt-0.5 block text-xs font-normal text-muted">
                {sample
                  ? 'Simulated statuses. No commands run.'
                  : 'Piteser checks local sign-in without sending a prompt.'}
              </span>
            </dt>
            <dd className="provider-state" aria-live="polite">
              <span
                className={cn(
                  'status-dot',
                  status === 'pending' ? 'pending' : status !== 'available' && 'error',
                )}
              />
              {labels[status]}
            </dd>
          </div>
          <div>
            <dt>Client</dt>
            <dd>{client}</dd>
          </div>
          <div>
            <dt>Command</dt>
            <dd>
              <code>{command}</code>
            </dd>
          </div>
          {provider.id === 'eopay' && (
            <div>
              <dt>Endpoint</dt>
              <dd>
                <code>https://pool.eopay.xyz</code>
              </dd>
            </div>
          )}
        </dl>
      </section>
      <section>
        <h2>Setup</h2>
        <div className="settings-group">
          {status === 'missing' && (
            <p className="provider-hint">
              Start Piteser from a shell where <code>{command}</code> is on the PATH.
            </p>
          )}
          <div className="provider-step">
            <h3>Sign in</h3>
            {provider.id === 'codex' ? (
              <>
                <p>
                  Install the Codex CLI, then sign in from the terminal you use to start Piteser.
                </p>
                <Command text="codex login" />
              </>
            ) : (
              <p>
                Use <code>claudeo</code> to connect to <code>pool.eopay.xyz</code>. The launcher
                manages your pool credential.
              </p>
            )}
          </div>
          <div className="provider-step">
            <h3>Check sign-in</h3>
            <p>Run this command in your terminal, then refresh the provider status.</p>
            <Command text={check} />
          </div>
        </div>
      </section>
    </Tabs.Panel>
  )
}

export function Providers() {
  const { data, isFetching, isError, refetch } = useProviders()
  const { provider = 'codex' } = useSearch({ from: '/providers' })
  const navigate = useNavigate({ from: '/providers' })
  const status = (id: Provider['id']): Status => (isError ? 'unknown' : (data?.[id] ?? 'pending'))
  return (
    <Tabs.Root
      orientation="vertical"
      className="providers"
      value={provider}
      onValueChange={(id) => {
        if (id === 'codex' || id === 'eopay')
          void navigate({ search: { provider: id }, replace: true, resetScroll: false })
      }}
    >
      <aside className="provider-sidebar" aria-label="Provider list">
        <div className="page-head">
          <PageTitle title="Providers" sample={!!data?.sample} />
        </div>
        <Tabs.List className="provider-list" aria-label="Providers" activateOnFocus>
          {providers.map((item) => (
            <Tabs.Tab key={item.id} value={item.id} className="provider-option">
              <ProviderIcon provider={item} />
              <span>
                <span className="block font-medium">{item.name}</span>
                <span className="mt-0.5 block text-xs text-muted">{labels[status(item.id)]}</span>
              </span>
            </Tabs.Tab>
          ))}
        </Tabs.List>
        <Button
          className="provider-refresh"
          size="small"
          variant="ghost"
          aria-label="Refresh provider status"
          title="Refresh provider status"
          onClick={() => void refetch()}
          disabled={isFetching}
        >
          <RefreshCw size={14} className={cn(isFetching && 'animate-spin')} />
          {isFetching ? (
            <span>Refreshing providers</span>
          ) : data && !isError ? (
            <CheckedAt time={data.checkedAt} />
          ) : (
            <span>Refresh</span>
          )}
        </Button>
      </aside>
      <div className="provider-body">
        {isError && (
          <div role="alert" className="notice">
            Couldn’t check the providers. Refresh to try again.
          </div>
        )}
        {providers.map((item) => (
          <ProviderDetails
            key={item.id}
            provider={item}
            status={status(item.id)}
            sample={!!data?.sample}
          />
        ))}
      </div>
    </Tabs.Root>
  )
}
