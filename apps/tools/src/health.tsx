import {
  Activity as ActivityIcon,
  ArrowUpRight,
  CircleAlert,
  CircleDashed,
  CircleOff,
  Clock3,
  Gauge,
  Globe,
  History,
  KeyRound,
  Plug,
  RefreshCw,
  ShieldCheck,
  ShieldQuestion,
  ShieldX,
  TimerOff,
  TriangleAlert,
} from 'lucide-react'
import {
  type CheckId,
  type Tool,
  type ToolActivity,
  toolStatus,
} from '@piteser/core/operations/tools'
import { routingLabel } from '@piteser/core/operations/classification'
import { Badge, href } from '@piteser/dashboard'
import { Button, cn } from '@piteser/ui'

type Status = ReturnType<typeof toolStatus>
const labels = {
  disabled: ['Disabled', 'neutral', CircleOff],
  configured: ['Configured', 'neutral', Plug],
  unchecked: ['Unchecked', 'info', CircleDashed],
  verified: ['Verified', 'success', ShieldCheck],
  reachable: ['Reachable', 'info', Globe],
  partial: ['Partial', 'warning', TriangleAlert],
  unauthorized: ['Auth rejected', 'danger', ShieldX],
  forbidden: ['Access denied', 'danger', ShieldX],
  'rate-limited': ['Rate limited', 'warning', Gauge],
  failed: ['Check failed', 'danger', CircleAlert],
  timeout: ['Timed out', 'warning', TimerOff],
  stale: ['Stale', 'warning', History],
} as const

export function StatusBadge({ status }: { status: Status }) {
  const [label, tone, Icon] = labels[status]
  return (
    <Badge tone={tone} className="shrink-0 gap-1 px-1.5 py-0.5">
      <Icon aria-hidden className="size-3.5" />
      {label}
    </Badge>
  )
}

const scopes = {
  'github-identity':
    'Verifies the GitHub user token. Private repository access and the Maintainer’s separate GitHub checks are outside this test.',
  'github-public': 'Checks the public GitHub API. Public search uses no account or token.',
  'notion-identity':
    'Verifies the Notion integration identity. Page visibility still depends on sharing settings.',
  'gmail-profile':
    'Reads the signed-in Gmail profile only. Message search and message content stay untouched.',
  'slack-installation':
    'Checks the bot, workspace, app and required scopes. Channel membership and message delivery stay untested.',
  'telegram-identity':
    'Verifies the bot identity. Owner chat delivery and personal Telegram rooms stay untested.',
  'codeo-catalog':
    'Checks whether the model catalogue returns usable models. No generation or client session is started.',
}
const explanations = {
  unchecked: 'No check recorded since this server started.',
  partial: 'The Slack bot responded, but the app or scope metadata was incomplete.',
  unauthorized: 'The service rejected authentication. Check the configured credential.',
  forbidden: 'The service denied the diagnostic request. Review its access scope.',
  'rate-limited': 'The service is limiting requests. Wait before checking again.',
  failed:
    'Could not confirm the response or expected identity. Check the connection and account configuration.',
  timeout: 'No response within eight seconds. Authorization remains unknown.',
  stale: 'The latest check is more than five minutes old. Check again for a current result.',
  verified: 'The check passed for this scope.',
  reachable: 'The public API responded. No authenticated access was tested.',
}

function Stamp({ at }: { at: number }) {
  const date = new Date(at)
  return (
    <time className="tabular-nums" dateTime={date.toISOString()} title={date.toLocaleString()}>
      {date.toDateString() !== new Date().toDateString() &&
        date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' · '}
      {date.toLocaleTimeString()}
    </time>
  )
}

function ageLabel(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  if (seconds < 60) return seconds + 's ago'
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago'
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago'
  return Math.floor(seconds / 86400) + 'd ago'
}

export function Health({
  tool,
  now,
  busy,
  onCheck,
}: {
  tool: Tool
  now: number
  busy: CheckId | undefined
  onCheck: (id: CheckId) => void
}) {
  const check = tool.check
  const state = toolStatus(tool, now)
  if (!check || state === 'disabled' || state === 'configured')
    return (
      <p className="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
        <ShieldQuestion className="mt-0.5 size-4 shrink-0" aria-hidden />
        {!tool.available
          ? 'This capability is off in the current configuration.'
          : tool.category === 'workspace'
            ? 'The workspace controls this feature locally.'
            : 'No live access check is available for this configuration. Current authorization is unknown.'}
      </p>
    )
  const wait = Math.max(0, Math.ceil(((check.retryAt ?? 0) - now) / 1000))
  const peak = Math.max(0, ...check.recent.map((event) => event.durationMs))
  const latest = check.recent[0]
  const [, tone, Icon] = labels[state]
  return (
    <section className="space-y-2" aria-label="Access check">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          <KeyRound aria-hidden className="size-4 text-primary" />
          Access check
        </h3>
        <Button
          size="sm"
          className="text-xs"
          disabled={!!busy || wait > 0}
          onClick={() => onCheck(check.id)}
        >
          <RefreshCw aria-hidden className={busy === check.id ? 'animate-spin' : undefined} />
          {busy === check.id ? 'Checking…' : wait ? 'Check in ' + wait + 's' : 'Check now'}
        </Button>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">{scopes[check.method]}</p>
      <p
        className={cn(
          'flex items-start gap-2 rounded-lg px-2.5 py-2 text-xs leading-4',
          tone === 'success' && 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300',
          tone === 'danger' && 'bg-red-500/10 text-red-800 dark:text-red-300',
          tone === 'warning' && 'bg-amber-500/10 text-amber-900 dark:text-amber-300',
          tone === 'info' && 'bg-blue-500/10 text-blue-800 dark:text-blue-300',
        )}
        role="status"
      >
        <Icon className="size-4 shrink-0" aria-hidden />
        {explanations[state]}
      </p>
      {latest && (
        <div className="space-y-1 pt-1">
          <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Clock3 className="size-3.5" aria-hidden /> Recent checks · This server session
            <span className="ml-auto tabular-nums">{ageLabel(now - latest.at)}</span>
          </div>
          <ul className="divide-y">
            {check.recent.map((event) => (
              <li
                key={event.at}
                className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5 text-xs"
              >
                <Stamp at={event.at} />
                {check.recent.length > 1 && peak > 0 && (
                  <div
                    aria-hidden
                    className="hidden h-1 flex-1 overflow-hidden rounded-full bg-secondary sm:block"
                  >
                    <div
                      className="h-full rounded-full bg-primary/70"
                      style={{ width: (event.durationMs / peak) * 100 + '%' }}
                    />
                  </div>
                )}
                <span className="ml-auto text-muted-foreground tabular-nums">
                  {event.durationMs} ms
                </span>
                <StatusBadge status={event.outcome} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

const samples = {
  model: 'Model calls from the latest 30 runs and 30 Slack classifications',
  discussion: 'Board discussions in the latest 30 runs',
  task: 'Assignments in the latest 30 runs',
  search: 'Searches with a recorded result',
  slack: 'Slack deliveries in the latest 1,000 events',
  telegram: 'Telegram DM deliveries in the latest 1,000 events',
}
export function Activity({ activity }: { activity: ToolActivity }) {
  const rows = [
    ['Completed', activity.completed, activity.latestCompletion, 'bg-emerald-500'],
    ['Failed', activity.failed, activity.latestFailure, 'bg-red-500'],
    ['Unconfirmed', activity.uncertain, activity.latestUncertain, 'bg-amber-500'],
  ] as const
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold">
        <ActivityIcon className="size-4 text-primary" aria-hidden /> Recorded activity
        <span className="rounded bg-secondary px-1.5 text-xs font-medium text-muted-foreground tabular-nums">
          {activity.completed + activity.failed + activity.uncertain}
        </span>
      </h3>
      <p className="text-xs text-muted-foreground">{samples[activity.sample]}</p>
      <div aria-hidden className="flex h-2 gap-0.5 overflow-hidden rounded-full">
        {rows.map(
          ([label, count, , color]) =>
            count > 0 && <div key={label} className={color} style={{ flex: count }} />,
        )}
      </div>
      <ul className="divide-y">
        {rows.map(
          ([label, count, last, color]) =>
            last && (
              <li
                className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-xs"
                key={label}
              >
                <strong className="flex items-center gap-1.5 font-medium tabular-nums">
                  <span className={cn('size-2 rounded-full', color)} aria-hidden />
                  {count} {label.toLowerCase()}
                </strong>
                <span className="text-muted-foreground">
                  Last <Stamp at={last.at} />
                </span>
                {last.work && (
                  <a
                    className="ml-auto inline-flex items-center gap-1 font-medium text-primary hover:underline"
                    href={
                      last.routing
                        ? href('activity', { ...last.work, stage: 'routing' })
                        : href('work', last.work)
                    }
                  >
                    {last.routing ? 'View routing' : 'Open work'}{' '}
                    <ArrowUpRight className="size-3.5" aria-hidden />
                  </a>
                )}
                {last.routing && (
                  <span className="basis-full text-muted-foreground">
                    Slack classification · {routingLabel(last.routing)}
                  </span>
                )}
              </li>
            ),
        )}
      </ul>
      <p className="text-xs text-muted-foreground">Past results do not establish current access.</p>
    </section>
  )
}
