import type { AutomationDetail, AutomationsResult } from '@piteser/core/operations/automations'
import { Badge, Card, href, SourceIcon, ToolIcon } from '@piteser/dashboard'
import {
  ArrowUpRight,
  AtSign,
  Bot,
  CircleAlert,
  Inbox,
  ListFilter,
  LockKeyhole,
  MessageCircle,
  Radio,
  Reply,
  Search,
  ShieldCheck,
  Workflow,
} from 'lucide-react'
import { Receipt, Receipts, Time, type Page } from './Receipts.tsx'

type Settings = AutomationsResult['slack']
type Detail = Extract<AutomationDetail, { kind: 'slack' }>

const origins = {
  direct: 'Direct mention via history',
  owner: 'Owner mention',
  name: 'Matched bot name',
  thread: 'Thread follow-up',
}
const labels = {
  sent: 'Confirmed by Slack',
  pending: 'Pending',
  sending: 'Sending',
  dismissed: 'Dismissed',
  unknown: 'Unconfirmed',
  failed: 'Failed',
}
const tones = {
  sent: 'success',
  pending: 'neutral',
  sending: 'info',
  dismissed: 'neutral',
  unknown: 'warning',
  failed: 'danger',
} as const

export function monitorLabel(settings: Settings) {
  const { monitor } = settings
  if (!monitor) return 'History unavailable'
  return !monitor.enabled ? 'Follow-ups off' : monitor.error ? 'Scan error' : 'Follow-ups on'
}

export function Slack({
  settings,
  detail,
  page,
}: {
  settings: Settings
  detail: Detail
  page: Page
}) {
  const { monitor } = settings
  const modes = [
    [Inbox, 'Owner messages', settings.ownerMessages],
    [AtSign, 'Channel mentions', settings.mentions],
    [ListFilter, 'Intent classification', settings.classifies],
    [Search, 'Private research', settings.research],
    [Workflow, 'Automatic Board handoff', settings.delegates],
    [Reply, 'Fixed workspace replies', settings.replies],
    [Bot, 'Checked answers to direct questions', settings.agentReplies],
  ] as const
  return (
    <>
      <Card className="divide-y">
        <div className="grid gap-2 p-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <ToolIcon id="slack" />
            <h2 className="text-base font-semibold tracking-tight">Slack monitoring</h2>
            <Badge tone={monitor?.error ? 'danger' : monitor?.enabled ? 'success' : 'neutral'}>
              {monitorLabel(settings)}
            </Badge>
            <a
              href={href('tools', { id: 'slack' })}
              className="ml-auto flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              <LockKeyhole className="size-3.5" aria-hidden /> Check access{' '}
              <ArrowUpRight aria-hidden className="size-4" />
            </a>
          </div>
          {monitor?.enabled && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-violet-500/5 px-2.5 py-2 text-[13px]">
              <p className="flex items-center gap-2 font-medium">
                <Radio aria-hidden className="size-4 text-violet-600 dark:text-violet-300" />
                {monitor.channels} joined internal {monitor.channels === 1 ? 'channel' : 'channels'}
              </p>
              <p className="text-xs text-muted-foreground">
                {monitor.checkedAt !== undefined ? (
                  <>
                    Last scan <Time at={monitor.checkedAt} />
                  </>
                ) : (
                  'Waiting for a completed scan'
                )}
              </p>
              {monitor.error && (
                <p role="alert" className="mt-1 flex items-start gap-2 text-destructive">
                  <CircleAlert aria-hidden className="size-4 shrink-0" />
                  {monitor.error}
                </p>
              )}
            </div>
          )}
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <ShieldCheck className="size-3.5 shrink-0 text-primary" aria-hidden /> Indirect and
            recovered mentions always require review before a reply.
          </p>
        </div>
        <div className="grid gap-2 px-3 py-2.5 text-[13px]">
          <h3 className="flex items-center gap-1.5 font-semibold">
            <MessageCircle aria-hidden className="size-4 text-sky-700 dark:text-sky-300" />
            Current behavior
          </h3>
          <dl className="grid gap-x-5 gap-y-1.5 sm:grid-cols-2 xl:grid-cols-3">
            {modes.map(([Icon, label, on]) => (
              <div key={label} className="flex items-center justify-between gap-3">
                <dt className="flex items-center gap-1.5">
                  <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  {label}
                </dt>
                <dd>
                  <Badge tone={on ? 'success' : 'neutral'}>{on ? 'On' : 'Off'}</Badge>
                </dd>
              </div>
            ))}
          </dl>
          <details>
            <summary className="w-fit cursor-pointer font-medium">
              Sender rules · {settings.fixedRules}
            </summary>
            <p className="pt-2 text-xs text-muted-foreground">
              Each rule permits fixed ping and help replies to one sender in one channel.
            </p>
            {detail.rules.map((rule) => (
              <div
                key={rule.channelId + '-' + rule.senderId}
                className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <span>
                  {rule.senderLabel ?? rule.senderId} ({rule.sender}) ·{' '}
                  {rule.channelLabel ?? rule.channelId}
                </span>
                <Time at={rule.createdAt} />
              </div>
            ))}
          </details>
        </div>
      </Card>
      <Receipts
        title="Mention history"
        total={detail.total}
        page={page}
        empty={
          settings.mentions
            ? 'No mentions recorded for this installation.'
            : 'Channel mentions are off.'
        }
      >
        {detail.requests.map((request) => {
          const ref = { kind: 'slack', id: request.id } as const
          return (
            <Receipt
              key={request.id}
              marker={<SourceIcon source="slack" className="size-4" />}
              intake={ref}
              work={ref}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium">{request.channelLabel ?? request.channelId}</span>
                <Badge tone={tones[request.status]}>{labels[request.status]}</Badge>
                {request.automatic && <Badge tone="info">Automatic reply</Badge>}
                {request.queued && <Badge>Handoff queued</Badge>}
                {request.delegated && <Badge>Delegated</Badge>}
                {request.research && <Badge>Research {request.research}</Badge>}
              </div>
              <p className="text-xs text-muted-foreground">
                <Time at={request.createdAt} />
                {request.recovered && ' · Recovered'}
                {request.observed && ' · ' + origins[request.observed]}
                {request.deciding && ' · Classifying'}
                {request.intent && ' · Intent ' + request.intent}
              </p>
              {request.assessment && (
                <p className="text-xs text-muted-foreground">
                  {request.assessment.observation === 'found'
                    ? 'Owner found the reply'
                    : 'Owner could not find the reply'}{' '}
                  · <Time at={request.assessment.at} />
                </p>
              )}
            </Receipt>
          )
        })}
      </Receipts>
    </>
  )
}
