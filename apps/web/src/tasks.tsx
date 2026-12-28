import { lazy, Suspense, useState } from 'react'
import {
  CheckCircle2,
  ChevronDown,
  Circle,
  FileText,
  ListChecks,
  LoaderCircle,
  Play,
  Square,
  Trash2,
} from 'lucide-react'
import {
  botLabel,
  type Bot,
  type Command,
  type Task,
  type TaskWork,
  type Workspace,
} from '@piteser/core'
import { Button, cn } from '@piteser/ui'
import { available, BotAvatar, coordinator, projectAccess, route } from './bots.tsx'
import type { Dispatch } from './tools.tsx'

const Markdown = lazy(() => import('./markdown.tsx'))

function Assignee({
  bots,
  id,
  label,
  disabled,
  assign,
  removed,
}: {
  bots: Bot[]
  id: string
  label: string
  disabled: boolean
  assign: (id: string) => void
  removed?: string | undefined
}) {
  const owner = bots.find((bot) => bot.id === id)
  return (
    <label className="relative flex h-11 min-w-0 flex-1 items-center gap-2 rounded-xl bg-secondary px-3 text-sm font-medium focus-within:ring-2 focus-within:ring-ring">
      <BotAvatar id={id} name={owner?.name ?? '?'} className="size-6 text-xs" />
      <span className="min-w-0 flex-1 truncate">
        {owner ? botLabel(owner) : (removed ?? 'Bot') + ' (removed)'}
      </span>
      {!disabled && <ChevronDown className="size-4 shrink-0 text-muted-foreground" />}
      <select
        aria-label={label}
        value={id}
        disabled={disabled}
        onChange={(e) => assign(e.target.value)}
        className="absolute inset-0 size-full cursor-pointer appearance-none text-base opacity-0 disabled:cursor-default"
      >
        {!owner && (
          <option value={id} disabled>
            Removed bot
          </option>
        )}
        {bots.map((bot) => (
          <option key={bot.id} value={bot.id}>
            {botLabel(bot)}
          </option>
        ))}
      </select>
    </label>
  )
}

const statuses = {
  running: 'Working…',
  stopping: 'Stopping…',
  cancelled: 'Stopped',
  completed: 'Report ready',
  failed: 'Failed',
}

export function Report({
  work,
  state,
  previous = false,
  expanded = false,
}: {
  work: TaskWork
  state: Workspace
  previous?: boolean
  expanded?: boolean
}) {
  const date = new Date(work.finishedAt ?? work.startedAt)
  return (
    <details open={expanded} className="group/report rounded-xl bg-secondary px-3">
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
        <FileText className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          {previous ? work.bot.name + ' · ' + statuses[work.status] : 'Review report'}
        </span>
        <ChevronDown className="size-4 shrink-0 transition-transform group-open/report:rotate-180" />
      </summary>
      <p className="border-t pt-2 text-xs leading-relaxed text-muted-foreground">
        <strong>{work.bot.name}</strong> · {route(state, work.bot)}
        <time className="block" dateTime={date.toISOString()}>
          {date.toLocaleString()}
        </time>
      </p>
      <div className="prose pt-2 pb-3">
        {work.report ? (
          <Suspense fallback={<p className="whitespace-pre-wrap">{work.report}</p>}>
            <Markdown text={work.report} />
          </Suspense>
        ) : (
          (work.error ?? statuses[work.status])
        )}
      </div>
    </details>
  )
}

type Props = { state: Workspace; dispatch: Dispatch }
export function TaskItem({
  state,
  dispatch,
  task,
  expandReport,
}: Props & { task: Task; expandReport?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [removing, remove] = useState(false)
  const { id, title, done, work } = task
  const ownerId = task.botId ?? coordinator
  const owner = state.bots.find((b) => b.id === ownerId)
  const locked = work?.status === 'running' || work?.status === 'stopping'
  const specialist = owner && !owner.coordinator
  const ready = owner && available(state, owner)
  async function act(command: Command) {
    if (busy) return
    setBusy(true)
    await dispatch(command)
    setBusy(false)
  }
  return (
    <section aria-label={title} className="min-w-0 space-y-2 border-t pt-2 pb-4">
      <div className="-mx-2 flex items-center gap-1">
        <Button
          variant="ghost"
          size="icon"
          disabled={busy || locked}
          aria-label={(done ? 'Reopen ' : 'Complete ') + title}
          onClick={() => void act({ type: 'task.set', id, done: !done })}
        >
          {done ? (
            <CheckCircle2 className="size-5 text-emerald-600" />
          ) : (
            <Circle className="size-5 text-muted-foreground" />
          )}
        </Button>
        <h3
          className={cn(
            'min-w-0 flex-1 text-[15px] font-medium whitespace-pre-wrap',
            done && 'text-muted-foreground line-through',
          )}
        >
          {title}
        </h3>
        <Button
          size="icon"
          variant="ghost"
          disabled={busy || locked}
          aria-label={'Remove ' + title}
          className="text-muted-foreground"
          onClick={() => remove(!removing)}
        >
          <Trash2 />
        </Button>
      </div>
      {removing && (
        <div className="flex flex-wrap items-center justify-end gap-2 rounded-xl border p-2">
          <p className="mr-auto text-sm">
            Delete this task{work || task.workHistory?.length ? ' and its reports' : ''}?
          </p>
          <Button variant="ghost" disabled={busy} onClick={() => remove(false)}>
            Keep
          </Button>
          <Button
            variant="destructive"
            disabled={busy || locked}
            onClick={() => void act({ type: 'task.delete', id })}
          >
            Delete
          </Button>
        </div>
      )}
      <div className="flex min-w-0 items-center gap-2">
        <Assignee
          bots={state.bots}
          id={ownerId}
          removed={task.botName}
          label={'Assign ' + title}
          disabled={done || locked || busy}
          assign={(botId) => void act({ type: 'task.assign', id, botId })}
        />
        {locked ? (
          <Button
            className="h-11"
            variant="outline"
            disabled={busy || work.status === 'stopping'}
            onClick={() => void act({ type: 'task.stop', id })}
          >
            <Square className="size-3.5 fill-current" />
            Stop
          </Button>
        ) : (
          !done &&
          specialist && (
            <Button
              className="h-11"
              disabled={busy || !ready}
              variant={work?.report ? 'outline' : 'default'}
              onClick={() => void act({ type: 'task.run', id, expectedBot: owner })}
            >
              <Play className="size-3.5" />
              {work?.report ? 'Run again' : work?.status === 'failed' ? 'Retry' : 'Run'}
            </Button>
          )
        )}
      </div>
      {!done && specialist && !locked && (
        <p className={cn('text-xs', ready ? 'text-muted-foreground' : 'text-destructive')}>
          {[route(state, owner), projectAccess(state, owner.id)].filter(Boolean).join(' · ')}
          {!ready && ' · Unavailable'}
        </p>
      )}
      {work && (
        <div className="space-y-2">
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            {locked && <LoaderCircle className="size-4 animate-spin" />}
            {work.error ?? statuses[work.status]}
          </p>
          {work.report && (
            <Report key={work.id} state={state} work={work} expanded={!!expandReport} />
          )}
        </div>
      )}
      {!!task.workHistory?.length && (
        <details className="space-y-1">
          <summary className="cursor-pointer py-2 text-sm text-muted-foreground">
            Previous runs ({task.workHistory.length})
          </summary>
          {task.workHistory.map((run) => (
            <Report key={run.id} state={state} work={run} previous />
          ))}
        </details>
      )}
      {!done && work?.report && (
        <Button
          variant="outline"
          className="h-11 w-full"
          disabled={busy}
          onClick={() => void act({ type: 'task.set', id, done: true })}
        >
          <CheckCircle2 />
          Mark done
        </Button>
      )}
    </section>
  )
}

export function Tasks({ state, dispatch }: Props) {
  const [title, setTitle] = useState('')
  const [botId, assign] = useState(coordinator)
  const [busy, setBusy] = useState(false)
  const owner = state.bots.find((b) => b.id === botId)
  const canAdd = owner && title.trim() && !busy
  const items = state.tasks.toSorted((a, b) => Number(a.done) - Number(b.done))
  async function add(run: boolean) {
    if (!canAdd || !owner) return
    setBusy(true)
    if (
      await dispatch(
        run
          ? { type: 'task.delegate', title: title.trim(), botId, expectedBot: owner }
          : { type: 'task.create', title: title.trim(), botId },
      )
    )
      setTitle('')
    setBusy(false)
  }
  return (
    <>
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault()
          void add(false)
        }}
      >
        <input
          className="field h-12"
          value={title}
          required
          maxLength={300}
          placeholder="Add a task"
          aria-label="Add a task"
          onChange={(event) => setTitle(event.target.value)}
        />
        <div className="flex gap-2">
          <Assignee
            bots={state.bots}
            id={botId}
            label="Assign new task"
            disabled={busy}
            assign={assign}
          />
          <Button
            className="h-11"
            disabled={!canAdd}
            variant={owner?.coordinator ? 'default' : 'outline'}
            onPointerDown={(e) => e.preventDefault()}
          >
            Add
          </Button>
        </div>
        {owner && !owner.coordinator && (
          <>
            <p
              className={cn(
                'text-xs',
                available(state, owner) ? 'text-muted-foreground' : 'text-destructive',
              )}
            >
              {[route(state, owner), projectAccess(state, owner.id)].filter(Boolean).join(' · ')}
              {!available(state, owner) && ' · Unavailable'}
            </p>
            <Button
              type="button"
              className="h-11 w-full"
              disabled={!canAdd || !available(state, owner)}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => void add(true)}
            >
              <Play /> Add and run
            </Button>
          </>
        )}
      </form>
      <p className="my-3 text-xs leading-relaxed text-muted-foreground">
        The selected model receives the title, role and any matching project evidence. Review the
        report before marking the task done.
      </p>
      {items.length ? (
        items.map((task) => (
          <TaskItem key={task.id} state={state} dispatch={dispatch} task={task} />
        ))
      ) : (
        <div className="flex flex-col items-center gap-2 py-9 text-sm text-muted-foreground">
          <ListChecks className="size-7 opacity-60" />
          Your task list is empty.
        </div>
      )}
    </>
  )
}
