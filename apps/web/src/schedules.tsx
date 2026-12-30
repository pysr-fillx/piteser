import { useId, useState } from 'react'
import {
  Bot,
  CalendarClock,
  GitBranch,
  Inbox,
  LockKeyhole,
  Pause,
  Play,
  Plus,
  Zap,
} from 'lucide-react'
import { OperationsLink } from './operations-link.tsx'
import {
  botLabel,
  formatScheduleTime,
  nextScheduleAt,
  privateScheduleTeam,
  projectNames,
  scheduleEvents,
  scheduleTrigger,
  type PrivateScheduleTeam,
  type ProjectKey,
  type Schedule,
  type ScheduleTrigger,
  type Workflow,
  type Workspace,
} from '@piteser/core'
import { Button, Panel } from '@piteser/ui'
import { available, BotAvatar, route } from './bots.tsx'
import type { Dispatch } from './tools.tsx'
import { QuestionRow } from './workflows.tsx'

const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const cadence = { daily: 'Every day', weekdays: 'Weekdays', weekly: 'Weekly' }
const reasons = {
  clock: 'Scheduled',
  event: 'Event',
  catchup: 'Missed runs combined',
  manual: 'Manual',
}
const outcomes = {
  started: 'Private run started',
  running: 'Run already in progress',
  prepared: 'Brief prepared',
  pending: 'Already waiting in Inbox',
  unavailable: 'Workflow unavailable',
}
function outcomeLabel(run: Schedule['history'][number]) {
  const label = outcomes[run.outcome]
  if (run.deferred === 'model') return label + ' · Model unavailable'
  if (run.deferred === 'capacity') return label + ' · All slots busy'
  return label
}
const field = 'field mt-1 h-11 font-normal text-foreground'
type Props = {
  state: Workspace
  dispatch: Dispatch
  project?: ProjectKey | undefined
  openWorkflows?: () => void
}
type Clock = Extract<ScheduleTrigger, { kind: 'time' }>
type Event = Extract<ScheduleTrigger, { kind: 'event' }>['event']

function description(trigger: ScheduleTrigger) {
  if (trigger.kind === 'event') return scheduleEvents[trigger.event]
  const when =
    trigger.cadence === 'weekly' ? 'Every ' + days[trigger.weekday] : cadence[trigger.cadence]
  return when + ' · ' + trigger.at + ' · ' + trigger.timeZone
}
function format(instant: number, trigger: ScheduleTrigger) {
  return formatScheduleTime(instant, trigger.kind === 'time' ? trigger.timeZone : undefined)
}

function PrivateTeam({ team, state }: { team: PrivateScheduleTeam; state: Workspace }) {
  return (
    <section aria-label="Private team and repository snapshots" className="grid min-w-0 gap-1">
      <ol className="divide-y border-y">
        {[...team.specialists, team.coordinator].map((bot, index) => (
          <li key={bot.id} className="flex min-w-0 items-start gap-2 py-2">
            <BotAvatar id={bot.id} name={bot.name} className="size-7 shrink-0" />
            <div className="min-w-0 flex-1">
              <strong className="text-[13px] font-semibold">
                {bot.coordinator ? 'Coordinator' : index + 1} · {botLabel(bot)}
              </strong>
              <p className="text-xs text-muted-foreground">
                {route(state, bot)}
                {!available(state, bot) && <span className="text-destructive"> · Unavailable</span>}
              </p>
              {team.repositories[index]?.map((repo) => (
                <p key={repo} className="mt-0.5 flex items-start gap-1 text-xs">
                  <GitBranch aria-hidden className="mt-0.5 size-3 shrink-0" />
                  {repo}
                </p>
              ))}
            </div>
          </li>
        ))}
      </ol>
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <LockKeyhole aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span>
          {team.repositories.some((repos) => repos.length)
            ? 'Only the listed read-only repository snapshots are shared.'
            : 'No repository snapshots are shared.'}{' '}
          Runs stay on the private Board. Posting and live lookups are disabled.
        </span>
      </p>
    </section>
  )
}

function Editor({
  item,
  jobs,
  state,
  dispatch,
  close,
}: {
  item?: Schedule | undefined
  jobs: Workflow[]
  state: Workspace
  dispatch: Dispatch
  close: () => void
}) {
  function selection(workflowId: string | undefined) {
    const job = jobs.find((candidate) => candidate.id === workflowId)
    return { workflowId, job, team: job && privateScheduleTeam(job, state) }
  }
  // Keep the displayed version and team fixed while another device edits
  // the workspace. The server checks these exact snapshots again at save.
  const [{ workflowId, job, team }, choose] = useState(() =>
    selection(item?.workflowId ?? jobs[0]?.id),
  )
  const [automatic, setAutomatic] = useState(item ? !!item.privateRunKey : true)
  const privateRun = automatic ? team : undefined
  const current = selection(workflowId)
  const stale =
    job?.version !== current.job?.version ||
    (privateRun && JSON.stringify(privateRun) !== JSON.stringify(current.team))
  const offline =
    privateRun &&
    [privateRun.coordinator, ...privateRun.specialists].some((bot) => !available(state, bot))
  const [kind, setKind] = useState<ScheduleTrigger['kind']>(item?.trigger.kind ?? 'time')
  const [clock, setClock] = useState<Clock>(
    item?.trigger.kind === 'time'
      ? item.trigger
      : {
          kind: 'time',
          cadence: 'weekdays',
          weekday: 1,
          at: '09:00',
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
  )
  const [event, setEvent] = useState<Event>(
    item?.trigger.kind === 'event' ? item.trigger.event : 'task.reported',
  )
  const [busy, setBusy] = useState(false)
  const zoneList = useId()
  const trigger = scheduleTrigger.safeParse(kind === 'time' ? clock : { kind, event }).data
  const next = trigger && nextScheduleAt(trigger, Date.now())
  async function save() {
    if (busy || !job || !trigger || stale || offline) return
    setBusy(true)
    const config = {
      workflowId: job.id,
      workflowVersion: job.version,
      trigger,
      ...(privateRun ? { privateRun } : {}),
    }
    const ok = await dispatch(
      item
        ? { type: 'schedule.edit', id: item.id, expected: item.version, ...config }
        : { type: 'schedule.create', ...config },
    )
    if (ok) close()
    else setBusy(false)
  }
  return (
    <Panel title={item ? 'Edit schedule' : 'New schedule'} close={close}>
      <form
        className="flow-form"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <label className="section-label">
          Workflow
          <select
            className={field}
            value={workflowId}
            onChange={(e) => choose(selection(e.target.value))}
          >
            {!current.job && <option value={workflowId}>Choose a workflow</option>}
            {jobs.map((job) => (
              <option key={job.id} value={job.id}>
                {job.title}
                {job.project ? ' · ' + projectNames[job.project] : ''}
              </option>
            ))}
          </select>
        </label>
        {job && <p className="text-sm text-muted-foreground">{job.brief}</p>}
        <label className="section-label">
          Trigger
          <select
            className={field}
            value={kind}
            onChange={(e) => setKind(e.target.value === 'event' ? 'event' : 'time')}
          >
            <option value="time">At a set time</option>
            <option value="event">After a local event</option>
          </select>
        </label>
        {kind === 'time' ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <label className="section-label">
                Repeat
                <select
                  className={field}
                  value={clock.cadence}
                  onChange={(e) =>
                    setClock({ ...clock, cadence: e.target.value as Clock['cadence'] })
                  }
                >
                  {Object.entries(cadence).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="section-label">
                Local time
                <input
                  className={field}
                  type="time"
                  value={clock.at}
                  required
                  onChange={(e) => setClock({ ...clock, at: e.target.value })}
                />
              </label>
            </div>
            {clock.cadence === 'weekly' && (
              <label className="section-label">
                Day of week
                <select
                  className={field}
                  value={clock.weekday}
                  onChange={(e) => setClock({ ...clock, weekday: Number(e.target.value) })}
                >
                  {days.map((day, index) => (
                    <option value={index} key={day}>
                      {day}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="section-label">
              Time zone
              <input
                className={field}
                list={zoneList}
                autoComplete="off"
                required
                value={clock.timeZone}
                onChange={(e) => setClock({ ...clock, timeZone: e.target.value })}
              />
              <datalist id={zoneList}>
                <option value="UTC" />
                {Intl.supportedValuesOf?.('timeZone').map((id) => (
                  <option key={id} value={id} />
                ))}
              </datalist>
            </label>
            {!trigger && (
              <p role="alert" className="text-sm text-destructive">
                Enter a valid local time and time zone, such as Asia/Bangkok.
              </p>
            )}
          </>
        ) : (
          <>
            <label className="section-label">
              Event
              <select
                className={field}
                value={event}
                onChange={(e) => setEvent(e.target.value as Event)}
              >
                {Object.entries(scheduleEvents).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-sm text-muted-foreground">
              Only {job?.project ? projectNames[job.project] + ' work' : 'work without a project'}{' '}
              qualifies. Workflow results and automatic Slack research are excluded. No report text
              is copied.
            </p>
          </>
        )}
        {job && (
          <div className="grid min-w-0 gap-2 rounded-xl border bg-[var(--surface)] px-3 py-2 text-sm">
            {team ? (
              <label className="flex min-h-9 cursor-pointer items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  checked={automatic}
                  disabled={busy}
                  onChange={(e) => setAutomatic(e.target.checked)}
                  className="size-4 shrink-0 accent-[var(--brand)]"
                />
                <Bot aria-hidden className="size-4 shrink-0 text-[var(--brand)]" />
                Run privately on each trigger
              </label>
            ) : (
              <p className="flex items-center gap-1.5 font-semibold">
                <Inbox aria-hidden className="size-4 text-[var(--brand)]" />
                Inbox review required
              </p>
            )}
            {privateRun ? (
              <>
                <p className="text-[13px]">Done when · {job.finish}</p>
                <PrivateTeam team={privateRun} state={state} />
              </>
            ) : (
              <p className="text-[13px] text-muted-foreground">
                {job.kind === 'delivery'
                  ? 'Live delivery checks need your approval.'
                  : job.inputs.length
                    ? 'This workflow needs answers before it can start.'
                    : !team
                      ? 'The private team is unavailable.'
                      : 'Each trigger prepares a private draft.'}{' '}
                Review the brief and start the team from Inbox.
              </p>
            )}
          </div>
        )}
        <div className="border-t pt-2 text-sm">
          {item &&
            (!trigger ||
              job?.id !== item.workflowId ||
              job.version !== item.workflowVersion ||
              description(trigger) !== description(item.trigger) ||
              !!item.privateRunKey !== !!privateRun) && (
              <p className="text-muted-foreground">
                Previously · {item.title} · {description(item.trigger)} ·{' '}
                {item.privateRunKey ? 'Automatic private runs' : 'Inbox drafts'}
              </p>
            )}
          {trigger && <strong>{description(trigger)}</strong>}
          {next && trigger && <p>Next when enabled · {format(next, trigger)}</p>}
          <p className="mt-1 text-xs text-muted-foreground">
            {privateRun
              ? 'Saving authorizes this team and these models to run without further review. Missed triggers combine into one run.'
              : 'Missed triggers combine into one Inbox draft. Agents wait for your review.'}
          </p>
          {item && !item.enabled && <p className="mt-2">This schedule will stay paused.</p>}
        </div>
        {stale ? (
          <div role="alert" className="text-sm text-destructive">
            The workflow, team or snapshots changed. Review the latest settings before saving.
            {current.job && (
              <Button
                type="button"
                variant="outline"
                className="mt-1"
                onClick={() => choose(current)}
              >
                Review latest settings
              </Button>
            )}
          </div>
        ) : (
          offline && (
            <p role="alert" className="text-sm text-destructive">
              A model is unavailable. Restore access or turn off automatic runs to save Inbox
              drafts.
            </p>
          )
        )}
        <Button size="lg" type="submit" disabled={busy || !job || !trigger || stale || offline}>
          {privateRun ? 'Authorize private runs' : item ? 'Save changes' : 'Enable schedule'}
        </Button>
      </form>
    </Panel>
  )
}

function Row({ item, state, dispatch, edit }: Props & { item: Schedule; edit: () => void }) {
  const [confirm, ask] = useState(false)
  const [busy, setBusy] = useState(false)
  const last = item.history[0]
  const pending = state.questions?.find((q) => q.workflow.id === item.workflowId)
  const Icon = item.trigger.kind === 'time' ? CalendarClock : Zap
  const Mode = item.privateRunKey ? Bot : Inbox
  async function change(type: 'schedule.set' | 'schedule.prepare' | 'schedule.delete') {
    setBusy(true)
    const revision = { id: item.id, expected: item.version }
    await dispatch(
      type === 'schedule.set'
        ? { type, ...revision, enabled: !item.enabled }
        : { type, ...revision },
    )
    setBusy(false)
  }
  return (
    <article className="flow-row">
      <div>
        <div className="flow-title">
          <h2>{item.title}</h2>
          <span>
            <Icon className="size-3.5" />
            {item.enabled ? 'Active' : 'Paused'}{' '}
            {item.project && ' · ' + projectNames[item.project]}
          </span>
        </div>
        <p className="mt-0.5">{description(item.trigger)}</p>
        <OperationsLink domain="automations" target={{ kind: 'schedule', id: item.id }}>
          Check history
        </OperationsLink>
        <p className="mt-1 flex items-center gap-1.5 text-xs font-medium">
          <Mode aria-hidden className="size-3.5 text-[var(--brand)]" />
          {item.privateRunKey ? 'Automatic private runs' : 'Inbox drafts'}
        </p>
        {item.privateRunKey && item.enabled && (
          <p className="mt-1 text-xs text-muted-foreground">
            {pending
              ? 'New triggers wait while this workflow has a draft in Inbox.'
              : 'Prepare now always creates a draft for review.'}
          </p>
        )}
      </div>
      <div>
        <div className="flex flex-wrap items-baseline gap-x-3 text-muted-foreground">
          {item.blocked ? (
            <p className="text-[var(--warning)]">
              Workflow, team or snapshot settings changed. Edit to review before resuming.
            </p>
          ) : (
            item.enabled && (
              <p>
                {item.nextAt
                  ? 'Next · ' + format(item.nextAt, item.trigger)
                  : 'Waiting for the next matching event'}
              </p>
            )
          )}
          {last ? (
            <details className="basis-full">
              <summary className="cursor-pointer py-1.5 hover:text-foreground pointer-coarse:py-3">
                Last · {format(last.at, item.trigger)} · {outcomeLabel(last)}
              </summary>
              <ol className="divide-y border-l pl-3">
                {item.history.map((run, index) => (
                  <li key={index} className="py-1.5 text-xs">
                    {format(run.at, item.trigger)} · {reasons[run.reason]} · {outcomeLabel(run)}
                  </li>
                ))}
              </ol>
            </details>
          ) : (
            <p className="text-xs">No runs yet</p>
          )}
        </div>
        {pending && (
          <QuestionRow key={pending.id} item={pending} state={state} dispatch={dispatch} inline />
        )}
      </div>
      <div className="flow-actions">
        <Button
          variant="outline"
          className="h-11"
          disabled={busy || item.blocked}
          onClick={() => void change('schedule.set')}
        >
          {item.enabled ? (
            <>
              <Pause />
              Pause
            </>
          ) : (
            <>
              <Play />
              Resume
            </>
          )}
        </Button>
        <div>
          {item.enabled && !pending && (
            <Button
              variant="ghost"
              className="h-11"
              disabled={busy}
              onClick={() => void change('schedule.prepare')}
            >
              Prepare now
            </Button>
          )}
          <Button variant="ghost" className="h-11" disabled={busy} onClick={edit}>
            Edit
          </Button>
          <Button variant="ghost" className="h-11" disabled={busy} onClick={() => ask(true)}>
            Delete
          </Button>
        </div>
      </div>
      {confirm && (
        <Panel title="Delete schedule?" close={() => ask(false)}>
          <p className="mb-4 text-sm">
            Stop future checks for “{item.title}” and remove this history. Existing Inbox drafts and
            Board work stay in place.
          </p>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => void change('schedule.delete')}
          >
            Delete schedule
          </Button>
        </Panel>
      )}
    </article>
  )
}

export function Schedules({ state, dispatch, project, openWorkflows }: Props) {
  const [action, edit] = useState<Schedule | 'new'>()
  const jobs = (state.workflows ?? []).filter((job) => !project || job.project === project)
  const schedules = (state.schedules ?? []).filter((item) => !project || item.project === project)
  return (
    <section className="workspace-page" aria-label="Schedules">
      <div className="page-content">
        <header className="page-heading">
          <h1>Schedules</h1>
          {!!jobs.length && (
            <Button className="h-11" onClick={() => edit('new')}>
              <Plus /> New schedule
            </Button>
          )}
        </header>
        <div className="flow-list">
          {!schedules.length && (
            <article>
              <div>
                <h2>
                  {!jobs.length
                    ? 'Start with a workflow'
                    : jobs.some((job) => privateScheduleTeam(job, state))
                      ? 'Choose when to run a workflow'
                      : 'Choose when to prepare a brief'}
                </h2>
                <p className="mt-0.5 text-muted-foreground">
                  {jobs.length
                    ? 'Set a time or choose an event. Research without inputs can run privately. Inputs and live checks need your review in Inbox.'
                    : 'Save a brief and team in Workflows, then choose when to run it.'}
                </p>
              </div>
              {!jobs.length && openWorkflows && (
                <Button
                  className="h-11 justify-self-start"
                  variant="outline"
                  onClick={openWorkflows}
                >
                  Open Workflows
                </Button>
              )}
            </article>
          )}
          {schedules.map((item) => (
            <Row
              key={item.id}
              item={item}
              state={state}
              dispatch={dispatch}
              edit={() => edit(item)}
            />
          ))}
        </div>
      </div>
      {action && (
        <Editor
          item={action === 'new' ? undefined : action}
          jobs={jobs}
          state={state}
          dispatch={dispatch}
          close={() => edit(undefined)}
        />
      )}
    </section>
  )
}
