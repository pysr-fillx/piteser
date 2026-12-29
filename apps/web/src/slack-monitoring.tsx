import { useState } from 'react'
import { ChevronRight, CircleAlert, Radio } from 'lucide-react'
import type { Workspace } from '@piteser/core'
import { Button, Panel } from '@piteser/ui'
import type { Dispatch } from './tools.tsx'

type Monitoring = NonNullable<Workspace['slackMonitoring']>

function status({ enabled, error, checkedAt, channels }: Monitoring) {
  if (!enabled) return 'Off'
  if (error) return 'Check failed'
  if (!checkedAt) return 'Checking…'
  return channels === 1 ? '1 channel' : channels + ' channels'
}

export function SlackMonitoring({
  monitoring,
  dispatch,
}: {
  monitoring: Monitoring
  dispatch: Dispatch
}) {
  const [open, show] = useState(false)
  const [busy, saving] = useState(false)
  const [failed, warn] = useState(false)
  const { enabled, expected, error, checkedAt } = monitoring
  const summary = status(monitoring)
  const Icon = enabled && error ? CircleAlert : Radio
  return (
    <>
      <button
        type="button"
        className="flex min-h-11 w-full shrink-0 items-center gap-2 rounded-xl bg-secondary px-3 text-left text-sm"
        aria-label="Slack follow-ups"
        aria-description={summary}
        onClick={() => show(true)}
      >
        <Icon className={enabled && error ? 'size-4 text-destructive' : 'size-4'} />
        <span className="flex-1 font-medium">Slack follow-ups</span>
        <span className="text-xs text-muted-foreground">{summary}</span>
        <ChevronRight className="size-4" />
      </button>
      {open && (
        <Panel title="Slack follow-ups" close={() => show(false)}>
          <div className="space-y-3 text-sm leading-relaxed">
            <div className="flex items-center justify-between gap-2 font-semibold">
              All joined internal channels
              <span className="rounded-full bg-secondary px-2 py-1 text-xs">
                {enabled ? 'On' : 'Off'}
              </span>
            </div>
            <p>
              Piteser checks new messages in every channel it joins, including private channels. It
              skips external channels and catches up after outages.
            </p>
            <p>
              AI reviews messages that tag you, name Piteser or reply in followed threads, plus
              missed mentions. It can start private research on the Board.
            </p>
            <p>You approve each reply. Live @Piteser mentions keep their existing rules.</p>
            {enabled && (
              <p role="status" className="text-xs text-muted-foreground">
                {summary}
                {!!checkedAt && ' · Last checked ' + new Date(checkedAt).toLocaleString()}
              </p>
            )}
            {enabled && error && <p role="alert">{error}</p>}
            {failed && <p role="alert">Couldn’t confirm the change. Check the current status.</p>}
            <Button
              key={expected}
              variant={enabled ? 'outline' : 'default'}
              className="h-11 rounded-full"
              disabled={busy}
              onClick={async () => {
                saving(true)
                warn(false)
                const ok = await dispatch({ type: 'slack.monitor', expected, enabled: !enabled })
                warn(!ok)
                saving(false)
              }}
            >
              {enabled ? 'Turn off follow-ups' : 'Enable follow-ups'}
            </Button>
          </div>
        </Panel>
      )}
    </>
  )
}
