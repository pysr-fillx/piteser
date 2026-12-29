import { useId, useState } from 'react'
import { CalendarClock, Pause, Play, Plus, Zap } from 'lucide-react'
import {
  nextScheduleAt,
  projectNames,
  scheduleEvents,
  scheduleTrigger,
  type ProjectKey,
  type Schedule,
  type ScheduleTrigger,
  type Workflow,
  type Workspace,
} from '@piteser/core'
import { Button, Panel } from '@piteser/ui'
import type { Dispatch } from './tools.tsx'
import { Questions } from './workflows.tsx'

const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const cadence = { daily: 'Every day', weekdays: 'Weekdays', weekly: 'Weekly' }
const reasons = {
  clock: 'Scheduled',
  event: 'Event',
  catchup: 'Missed runs combined',
  manual: 'Manual',
}
const outcomes = {
  prepared: 'Brief prepared',
  pending: 'Already waiting in Inbox',
  unavailable: 'Workflow unavailable',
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
  return new Date(instant).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
    ...(trigger.kind === 'time' ? { timeZone: trigger.timeZone } : {}),
  })
}

function Editor({
  item,
  jobs,
  dispatch,
  close,
}: {
  item?: Schedule | undefined
  jobs: Workflow[]
  dispatch: Dispatch
  close: () => void
}) {
  const [workflowId, choose] = useState(item?.workflowId ?? jobs[0]?.id)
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
  const job = jobs.find((candidate) => candidate.id === workflowId)
  const trigger = scheduleTrigger.safeParse(kind === 'time' ? clock : { kind, event }).data
  const next = trigger && nextScheduleAt(trigger, Date.now())
  async function save() {
    if (!job || !trigger) return
    setBusy(true)
    const config = { workflowId: job.id, workflowVersion: job.version, trigger }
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
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <label className="section-label">
          Workflow
          <select className={field} value={workflowId} onChange={(e) => choose(e.target.value)}>
            {!job && <option value={workflowId}>Choose a workflow</option>}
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
        <div className="rounded-xl bg-[var(--surface-subtle)] p-3 text-sm leading-relaxed">
          {item && (
            <p className="text-muted-foreground">
              Previously · {item.title} · {description(item.trigger)}
            </p>
          )}
          {trigger && <strong>{description(trigger)}</strong>}
          {next && trigger && <p>Next when enabled · {format(next, trigger)}</p>}
          <p className="mt-2">
            Prepare one private brief in Inbox. Missed runs combine into one reminder. No model
            runs, lookups or messages until you review the brief and start work.
          </p>
          {item && !item.enabled && <p className="mt-2">This schedule will stay paused.</p>}
        </div>
        <Button size="lg" type="submit" disabled={busy || !job || !trigger}>
          {item ? 'Save changes' : 'Enable schedule'}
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
    <article className="min-w-0 rounded-2xl border bg-background p-4 sm:p-5">
      <div className="flex items-center gap-2 text-xs font-medium text-[var(--brand)]">
        <Icon className="size-4" />
        {item.enabled ? 'Active' : 'Paused'} {item.project && ' · ' + projectNames[item.project]}
      </div>
      <h2 className="mt-2 text-lg font-semibold tracking-tight">{item.title}</h2>
      <p className="mt-1 text-sm">{description(item.trigger)}</p>
      <div className="my-3 space-y-1 text-sm text-muted-foreground">
        {item.blocked ? (
          <p className="text-[var(--warning)]">
            Paused because the workflow or team changed. Edit to review it.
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
          <details>
            <summary className="cursor-pointer">
              Last · {format(last.at, item.trigger)} · {outcomes[last.outcome]}
            </summary>
            <ol className="mt-2 divide-y rounded-xl bg-[var(--surface-subtle)] px-3">
              {item.history.map((run, index) => (
                <li key={index} className="py-2 text-xs">
                  {format(run.at, item.trigger)} · {reasons[run.reason]} · {outcomes[run.outcome]}
                </li>
              ))}
            </ol>
          </details>
        ) : (
          <p>No runs yet</p>
        )}
      </div>
      <div className="flex flex-wrap gap-1">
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
      {pending && (
        <div className="mt-3">
          <Questions state={state} dispatch={dispatch} questionId={pending.id} />
        </div>
      )}
      {confirm && (
        <Panel title="Delete schedule?" close={() => ask(false)}>
          <p className="mb-4 text-sm">
            Stop future reminders for “{item.title}” and remove this run history. Any brief already
            in Inbox stays there.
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
          <div>
            <h1>Schedules</h1>
            <p>Prepare a private workflow brief when it’s due or when work changes.</p>
          </div>
          {!!jobs.length && (
            <Button className="h-11" onClick={() => edit('new')}>
              <Plus /> New schedule
            </Button>
          )}
        </header>
        <div className="grid gap-3">
          {!schedules.length && (
            <article className="rounded-2xl border bg-background p-5">
              <CalendarClock className="mb-4 size-6 text-[var(--brand)]" />
              <h2 className="font-semibold">
                {jobs.length ? 'Choose when to prepare a brief' : 'Start with a workflow'}
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                {jobs.length
                  ? 'Set a weekly review or follow up after a task fails. A reminder waits for you in Inbox before any agent starts.'
                  : 'Save a private brief and team in Workflows, then come back to choose when to prepare it.'}
              </p>
              {!jobs.length && openWorkflows && (
                <Button className="mt-4 h-11" variant="outline" onClick={openWorkflows}>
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
          dispatch={dispatch}
          close={() => edit(undefined)}
        />
      )}
    </section>
  )
}
