import { projectNames, scheduleEvents } from '@piteser/core'
import type {
  AutomationDetail,
  AutomationFocus,
  AutomationGoal,
  AutomationsResult,
  ScheduleRule,
} from '@piteser/core/operations/automations'
import { Badge, Card, href } from '@piteser/dashboard'
import { cn } from '@piteser/ui'
import { useEffect, useState } from 'react'
import {
  AlarmClockCheck,
  ArrowRight,
  ArrowUpRight,
  Bot,
  Boxes,
  CalendarClock,
  CalendarDays,
  CircleAlert,
  CirclePause,
  ClipboardList,
  Clock3,
  FileInput,
  FileText,
  Globe2,
  Hand,
  Inbox,
  RotateCcw,
  Target,
  UserRoundCheck,
  Users,
  Workflow,
  Zap,
} from 'lucide-react'
import { Receipt, Receipts, RunStatus, Time, type Page } from './Receipts.tsx'

type Job = AutomationsResult['workflows'][number]
type Inspect = (focus: AutomationFocus) => void
type ScheduleInfo = Extract<AutomationDetail, { kind: 'schedule' }>
const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

export function triggerLabel({ trigger }: ScheduleRule) {
  if (trigger.kind === 'event') return scheduleEvents[trigger.event]
  const cadence =
    trigger.cadence === 'weekly'
      ? days[(trigger.weekday + 6) % 7]
      : trigger.cadence === 'daily'
        ? 'Daily'
        : 'Weekdays'
  return cadence + ' at ' + trigger.at + ' · ' + trigger.timeZone
}

export function TriggerIcon({ rule }: { rule: ScheduleRule }) {
  const Icon = rule.trigger.kind === 'event' ? Zap : CalendarClock
  return <Icon className="size-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden />
}

export function RuleStatus({ rule }: { rule: ScheduleRule }) {
  if (rule.blocked)
    return (
      <Badge tone="danger">
        <CircleAlert aria-hidden className="size-3" />
        Blocked
      </Badge>
    )
  if (rule.retry || rule.overdueMs)
    return (
      <Badge tone="danger">
        <RotateCcw aria-hidden className="size-3" />
        {rule.retry ? 'Retrying' : 'Overdue'}
      </Badge>
    )
  return rule.enabled ? (
    <Badge tone="success">
      {rule.automatic ? (
        <Zap className="size-3" aria-hidden />
      ) : (
        <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />
      )}
      {rule.automatic ? 'Auto' : 'Enabled'}
    </Badge>
  ) : (
    <Badge>
      <CirclePause aria-hidden className="size-3" />
      Paused
    </Badge>
  )
}

const failures = {
  storage: 'Storage error',
  workflow: 'Workflow error',
  calendar: 'Calendar error',
  check: 'Check failed',
}

function Overdue({ ms, observedAt }: { ms: number; observedAt: number }) {
  // Count from the server's reported delay, even on a device in another
  // time zone or with an inaccurate wall clock.
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.floor((ms + Math.max(0, now - observedAt)) / 1000)
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  return (
    <span role="timer" className="tabular-nums">
      Overdue by {hours > 0 && hours + 'h '}
      {(hours > 0 || minutes > 0) && minutes + 'm '}
      {seconds % 60}s
    </span>
  )
}

function Cadence({ rule }: { rule: ScheduleRule }) {
  const { trigger, nextAt } = rule
  if (trigger.kind === 'event')
    return (
      <div className="grid content-center gap-1.5 px-3 py-2.5">
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <TriggerIcon rule={rule} />
          Matching private work
        </p>
        <p className="font-semibold">{triggerLabel(rule)}</p>
        <p className="text-xs text-muted-foreground">
          Event cursor <span className="font-mono">{rule.through}</span>
        </p>
      </div>
    )
  return (
    <div className="grid min-w-0 content-center gap-2 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Clock3 className="size-4 text-amber-700 dark:text-amber-300" aria-hidden />
        <strong className="text-xl leading-none font-semibold tracking-tight tabular-nums">
          {trigger.at}
        </strong>
        <span className="text-[13px] font-medium capitalize">{trigger.cadence}</span>
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          <Globe2 aria-hidden className="size-3.5" />
          {trigger.timeZone}
        </span>
      </div>
      <div role="img" aria-label={triggerLabel(rule)} className="grid max-w-sm grid-cols-7 gap-1">
        {days.map((day, i) => {
          const scheduled =
            trigger.cadence === 'daily' ||
            (trigger.cadence === 'weekdays' ? i < 5 : trigger.weekday === (i + 1) % 7)
          return (
            <span
              key={day}
              aria-hidden
              className={cn(
                'rounded-md border py-1 text-center text-[11px] leading-4 font-medium',
                scheduled
                  ? 'border-amber-500/40 bg-amber-500/15 font-semibold text-amber-950 dark:text-amber-200'
                  : 'border-transparent bg-secondary text-muted-foreground',
              )}
            >
              {day.slice(0, 3)}
            </span>
          )
        })}
      </div>
      {nextAt !== undefined && (
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <AlarmClockCheck className="size-3.5 text-primary" aria-hidden />
          {rule.retry || rule.overdueMs ? 'Scheduled for' : 'Next check'}{' '}
          <span className="text-foreground">
            <Time at={nextAt} zone={trigger.timeZone} />
          </span>
        </p>
      )}
    </div>
  )
}

function ApprovalFlow({ draft, automatic }: { draft: Job['pending']; automatic?: boolean }) {
  if (automatic)
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-b-xl bg-primary/5 px-3 py-2 text-xs text-muted-foreground [&>span]:inline-flex [&>span]:items-center [&>span]:gap-1.5 [&_svg]:size-3.5">
        <span>
          <Zap aria-hidden className="text-amber-700 dark:text-amber-300" />
          Automatic trigger
        </span>
        <ArrowRight aria-hidden />
        <span>
          <UserRoundCheck aria-hidden className="text-primary" />
          Check approved team
        </span>
        <ArrowRight aria-hidden />
        <span className="font-medium text-primary">
          <Bot aria-hidden />
          Private research
        </span>
        <span className="md:ml-auto">No posting or live checks</span>
        {draft && <Draft draft={draft} />}
      </div>
    )
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-b-xl bg-secondary/40 px-3 py-2 text-xs text-muted-foreground [&>span]:inline-flex [&>span]:items-center [&>span]:gap-1.5 [&_svg]:size-3.5">
      <span>
        <Inbox aria-hidden className="text-sky-700 dark:text-sky-300" />
        One private Inbox draft per workflow
      </span>
      <ArrowRight aria-hidden />
      <span>
        <UserRoundCheck aria-hidden className="text-amber-700 dark:text-amber-300" />
        Owner review
      </span>
      <ArrowRight aria-hidden />
      <span>
        <Bot aria-hidden className="text-primary" />
        Agent run
      </span>
      {draft && <Draft draft={draft} />}
    </div>
  )
}

function Draft({ draft }: { draft: NonNullable<Job['pending']> }) {
  return (
    <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground xl:ml-auto">
      <Badge tone="warning">
        <ClipboardList aria-hidden className="size-3.5" />
        {draft.ready ? 'Ready for review' : 'Waiting for input'}
      </Badge>
      <span>
        Expires <Time at={draft.expiresAt} />
      </span>
      <a
        href={href('work', draft.work)}
        className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
      >
        Open brief <ArrowUpRight aria-hidden className="size-3.5" />
      </a>
    </p>
  )
}

function offsetLabel(minutes: number) {
  const abs = Math.abs(minutes)
  const hours = Math.floor(abs / 60)
  return 'UTC' + (minutes < 0 ? '−' : '+') + hours + ':' + String(abs % 60).padStart(2, '0')
}

function Goal({ goal }: { goal: AutomationGoal }) {
  return (
    <section className="grid min-w-0 content-center gap-1.5 px-3 py-2.5 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <h3 className="inline-flex items-center gap-1.5 font-semibold">
          <Target aria-hidden className="size-4 self-center text-primary" /> Done when
        </h3>
        <p className="min-w-0 leading-5 whitespace-pre-wrap">{goal.finish}</p>
      </div>
      {goal.reports && (
        <details>
          <summary className="w-fit cursor-pointer font-medium">
            Approved Slack reports · {goal.reports.length}
          </summary>
          {goal.reports.map((report) => (
            <p className="pt-2 text-xs" key={report.channel + ':' + report.title}>
              {report.title} · #{report.channel} · {offsetLabel(report.offsetMinutes)}
              {report.period && ' · Previous week'}
            </p>
          ))}
        </details>
      )}
      {goal.inputs.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <FileInput className="size-3.5" aria-hidden />
            Inputs
          </span>
          {goal.inputs.map((label) => (
            <Badge key={label}>{label}</Badge>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <Users className="size-3.5" aria-hidden />
          Specialists
        </span>
        {goal.team.map((bot) => (
          <a
            key={bot.id}
            href={href('agents', { id: bot.id })}
            className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs font-medium hover:bg-secondary"
          >
            <Bot aria-hidden className="size-4 shrink-0 text-primary" />
            {bot.name}
            {!bot.eligible && <span className="text-destructive">Unavailable</span>}
            <ArrowUpRight aria-hidden className="size-3.5 shrink-0" />
          </a>
        ))}
      </div>
    </section>
  )
}

const reasons = {
  clock: { label: 'Scheduled time', icon: CalendarDays },
  event: { label: 'Event', icon: Zap },
  manual: { label: 'Manual check', icon: Hand },
  catchup: { label: 'Catch-up', icon: RotateCcw },
}
const outcomes = {
  started: { label: 'Private run started', icon: Zap, tone: 'success', color: 'bg-primary' },
  running: { label: 'Run already active', icon: Clock3, tone: 'info', color: 'bg-sky-500' },
  prepared: { label: 'Draft created', icon: FileText, tone: 'info', color: 'bg-sky-500' },
  pending: { label: 'Draft already open', icon: Inbox, tone: 'warning', color: 'bg-amber-500' },
  unavailable: { label: 'Unavailable', icon: CircleAlert, tone: 'danger', color: 'bg-red-500' },
} as const

function CheckHistory({ checks }: { checks: ScheduleInfo['checks'] }) {
  if (checks.length < 2) return null
  return (
    <div className="flex gap-0.5" aria-hidden>
      {checks.toReversed().map((check) => (
        <span
          key={check.entry}
          title={outcomes[check.outcome].label}
          className={cn('h-3 w-2 rounded-xs', outcomes[check.outcome].color)}
        />
      ))}
    </div>
  )
}

export function Schedule({
  rule,
  observedAt,
  detail,
  inspect,
  hasWorkflow,
}: {
  rule: ScheduleRule
  observedAt: number
  detail: ScheduleInfo
  inspect: Inspect
  hasWorkflow: boolean
}) {
  const pending = detail.checks.find((check) => check.pending)?.pending
  const zone = rule.trigger.kind === 'time' ? rule.trigger.timeZone : undefined
  const { retry, overdueMs } = rule
  return (
    <>
      <Card className="min-w-0 divide-y">
        <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
          <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-amber-500/10">
            <TriggerIcon rule={rule} />
          </span>
          <h2 className="text-base font-semibold tracking-tight">{rule.title}</h2>
          <RuleStatus rule={rule} />
          <Badge>
            <Boxes className="size-3" aria-hidden />
            {rule.project ? projectNames[rule.project] : 'No project'}
          </Badge>
          {hasWorkflow && (
            <button
              type="button"
              className="ml-auto flex w-fit items-center gap-1 text-xs font-medium text-primary hover:underline"
              onClick={() => inspect({ kind: 'workflow', id: rule.workflowId })}
            >
              <Workflow aria-hidden className="size-3.5" />
              {detail.goal ? 'View workflow' : 'View current workflow'}{' '}
              <ArrowUpRight aria-hidden className="size-3.5" />
            </button>
          )}
        </div>
        {(retry || overdueMs > 0) && (
          <div
            role="status"
            className="flex flex-wrap items-center gap-x-4 gap-y-1 bg-destructive/5 px-3 py-2 text-xs"
          >
            {retry && (
              <>
                <strong className="inline-flex items-center gap-1.5 text-destructive">
                  <CircleAlert aria-hidden className="size-4" />
                  {failures[retry.category]} · {retry.attempts}{' '}
                  {retry.attempts === 1 ? 'failure' : 'failures'}
                </strong>
                <span>
                  Last failure <Time at={retry.failedAt} zone={zone} />
                </span>
                <span>
                  Next retry <Time at={retry.retryAt} zone={zone} />
                </span>
              </>
            )}
            {(overdueMs > 0 ||
              (retry && rule.nextAt === undefined) ||
              retry?.since === rule.nextAt) && <Overdue ms={overdueMs} observedAt={observedAt} />}
          </div>
        )}
        <div className="grid min-w-0 divide-y lg:grid-cols-[minmax(18rem,41%)_minmax(0,1fr)] lg:divide-x lg:divide-y-0">
          <Cadence rule={rule} />
          {detail.goal ? (
            <Goal goal={detail.goal} />
          ) : (
            <p className="flex items-center gap-2 p-3 text-[13px] text-destructive">
              <CircleAlert aria-hidden className="size-4 shrink-0" />
              {hasWorkflow
                ? 'The workflow changed. This schedule still targets an earlier version.'
                : 'The scheduled workflow is unavailable.'}
            </p>
          )}
        </div>
        <ApprovalFlow draft={pending} automatic={rule.automatic} />
      </Card>
      <Receipts
        title="Recent checks"
        total={detail.checks.length}
        summary={<CheckHistory checks={detail.checks} />}
        empty="No checks recorded for this schedule yet."
      >
        {detail.checks.map((check) => {
          const { icon: Icon, label } = reasons[check.reason]
          const outcome = outcomes[check.outcome]
          return (
            <Receipt
              key={check.entry}
              marker={<Icon aria-hidden className="size-4 text-amber-700 dark:text-amber-300" />}
              intake={{ kind: 'schedule', id: rule.id, entry: check.entry }}
              work={check.work && { kind: 'discussion', id: check.work.id }}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium">{label}</span>
                <Badge tone={outcome.tone}>
                  <outcome.icon aria-hidden className="size-3" />
                  {outcome.label}
                </Badge>
                {check.deferred && (
                  <Badge tone="warning">
                    {check.deferred === 'model' ? 'Model unavailable' : 'Agent busy'} · review draft
                  </Badge>
                )}
                {check.triggeredBy && (
                  <a
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                    href={href('work', check.triggeredBy)}
                  >
                    <Zap className="size-3.5" aria-hidden />
                    {check.reason === 'catchup' ? 'Latest triggering ' : 'Triggering '}
                    {check.triggeredBy.kind === 'task' ? 'task' : 'discussion'}
                    <ArrowUpRight className="size-3" aria-hidden />
                  </a>
                )}
                {check.work && <RunStatus work={check.work} version={rule.workflowVersion} />}
              </div>
              <p className="text-xs text-muted-foreground">
                <Time at={check.at} zone={zone} />
                {check.dueAt !== undefined &&
                  Math.floor(check.dueAt / 1000) !== Math.floor(check.at / 1000) && (
                    <>
                      {' '}
                      · Due <Time at={check.dueAt} zone={zone} />
                    </>
                  )}
              </p>
            </Receipt>
          )
        })}
      </Receipts>
    </>
  )
}

export function WorkflowDetail({
  job,
  detail,
  rules,
  inspect,
  page,
}: {
  job: Job
  detail: Extract<AutomationDetail, { kind: 'workflow' }>
  rules: ScheduleRule[]
  inspect: Inspect
  page: Page
}) {
  return (
    <>
      <Card className="divide-y">
        <div className="grid gap-1.5 px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Workflow aria-hidden className="size-5 text-primary" />
            <h2 className="text-base font-semibold tracking-tight">{job.title}</h2>
            <Badge>{job.project ? projectNames[job.project] : 'No project'}</Badge>
            <Badge>{job.kind === 'delivery' ? 'Delivery check' : 'Research'}</Badge>
          </div>
        </div>
        <Goal goal={detail.goal} />
        <div className="grid gap-1.5 px-3 py-2.5 text-[13px]">
          <h3 className="flex items-center gap-1.5 font-semibold">
            <Clock3 aria-hidden className="size-4 text-amber-700 dark:text-amber-300" />
            Schedules
          </h3>
          {rules.map((rule) => (
            <button
              type="button"
              key={rule.id}
              onClick={() => inspect({ kind: 'schedule', id: rule.id })}
              className="flex flex-wrap items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left hover:bg-secondary"
            >
              <TriggerIcon rule={rule} />
              <span className="flex-1">{triggerLabel(rule)}</span>
              {rule.workflowVersion !== job.version && (
                <Badge tone="warning">Earlier version</Badge>
              )}
              {job.pending?.scheduleId === rule.id && <Badge tone="info">Draft source</Badge>}
              <RuleStatus rule={rule} />
            </button>
          ))}
          {!rules.length && <p className="text-muted-foreground">Manual preparation only.</p>}
        </div>
        <ApprovalFlow
          draft={job.pending}
          automatic={rules.some((rule) => rule.automatic && rule.enabled)}
        />
      </Card>
      <Receipts
        title="Workflow runs"
        total={detail.total}
        page={page}
        empty="No work has started for this workflow yet."
      >
        {detail.work.map((work) => (
          <Receipt
            key={work.id}
            marker={<Workflow aria-hidden className="size-4 text-primary" />}
            work={{ kind: 'discussion', id: work.id }}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <Time at={work.createdAt} />
              <RunStatus work={work} version={job.version} />
            </div>
          </Receipt>
        ))}
      </Receipts>
    </>
  )
}
