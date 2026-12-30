import { useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import {
  Activity,
  ArrowUpRight,
  Check,
  ChevronDown,
  CircleAlert,
  CircleStop,
  LoaderCircle,
} from 'lucide-react'
import { OperationsLink } from './operations-link.tsx'
import {
  activeRuns,
  runLimit,
  type ModelCall,
  type TimelineRun,
  type Workspace,
} from '@piteser/core'
import { Button, Panel, cn } from '@piteser/ui'
import { api } from './api.ts'
import { displayBrief } from './mention.ts'
import { Report, TaskItem } from './tasks.tsx'
import type { Dispatch } from './tools.tsx'
import './timeline.css'

type Props = {
  state: Workspace
  dispatch: Dispatch
  openThread: (id: string, turnId?: string) => void
  openBoard: (id: string) => void
}

const categories = { all: 'All', thread: 'Chats', discussion: 'Board', task: 'Tasks' }
const statuses = {
  running: 'Running',
  completed: 'Finished',
  failed: 'Failed',
  cancelled: 'Stopped',
  interrupted: 'Interrupted',
}
const formatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
})
const numbers = new Intl.NumberFormat()
function duration(start: number, finish?: number) {
  if (finish === undefined || finish < start) return ''
  const ms = finish - start
  if (ms < 1000) return ms + ' ms'
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' s'
  return Math.floor(ms / 60000) + ' min ' + Math.floor((ms / 1000) % 60) + ' s'
}

function RunStatus({ run }: { run: TimelineRun }) {
  const Icon = {
    running: LoaderCircle,
    completed: Check,
    failed: CircleAlert,
    cancelled: CircleStop,
  }[run.status]
  return (
    <span className="timeline-status" data-status={run.status}>
      <Icon className={cn('size-4', run.status === 'running' && 'motion-safe:animate-spin')} />
      {statuses[run.status]}
    </span>
  )
}

function evidence(call: ModelCall) {
  const { history, memories, files, tasks, project, patch, slack, projectBrief } = call.evidence
  const counts = [
    history && history + (history === 1 ? ' prior turn' : ' prior turns'),
    memories && memories + (memories === 1 ? ' memory' : ' memories'),
    tasks && tasks + (tasks === 1 ? ' task' : ' tasks'),
    files && files + (files === 1 ? ' file' : ' files'),
    projectBrief && 'Project brief',
    project && 'Project context',
    patch && 'Approved source for a private patch',
    slack && 'Slack check · ' + slack.replaceAll('_', ' '),
  ]
  return counts.filter(Boolean).join(' · ')
}

function Call({ call, index }: { call: ModelCall; index: number }) {
  const context = evidence(call)
  const { usage } = call
  return (
    <li className="space-y-0.5 py-2 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-2">
        <strong className="text-sm text-foreground">
          {index + 1}. {call.model}
        </strong>
        <span>{call.provider}</span>
        <span className="ml-auto">
          {statuses[call.status]} {duration(call.startedAt, call.finishedAt)}
        </span>
      </div>
      <div>
        {usage ? (
          <span className="tabular-nums">
            {numbers.format(usage.input)} input · {numbers.format(usage.output)} output ·{' '}
            {numbers.format(usage.total)} tokens
          </span>
        ) : (
          'Token usage unavailable'
        )}
      </div>
      {context && <div className="leading-relaxed">Context · {context}</div>}
    </li>
  )
}

export function Timeline({ state, dispatch, openThread, openBoard }: Props) {
  const active = activeRuns(state)
  const available = Math.max(0, runLimit - active)
  const [kind, filter] = useState<keyof typeof categories>('all')
  const [selected, show] = useState<TimelineRun>()
  const timeline = useInfiniteQuery({
    queryKey: ['timeline'],
    queryFn: ({ pageParam, signal }) => api.timeline(pageParam, signal),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => page.next,
    staleTime: 0,
  })
  const chats = new Map(state.threads.map((thread) => [thread.id, thread]))
  const boards = new Map(state.discussions.map((post) => [post.id, post]))
  const tasks = new Map(state.tasks.map((task) => [task.id, task]))
  const task = selected && tasks.get(selected.id)
  const old = task?.workHistory?.find((work) => work.id === selected?.runId)
  const runs =
    timeline.data?.pages
      .flatMap((page) => page.runs)
      .filter((run) => kind === 'all' || run.kind === kind) ?? []
  const calls = runs.flatMap((run) => run.calls)
  const counts = calls.flatMap((call) => (call.usage ? [call.usage.total] : []))
  const total = counts.reduce((a, b) => a + b, 0)
  return (
    <section className="workspace-page" aria-label="Execution timeline">
      <div className="page-content">
        <header className="page-heading">
          <h1>Timeline</h1>
          <div
            role="status"
            className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums text-muted-foreground"
          >
            <span className="flex gap-1" aria-hidden>
              {Array.from({ length: runLimit }, (_, i) => (
                <span
                  key={i}
                  className={cn(
                    'h-2 w-5 rounded-full',
                    i < active ? 'bg-[var(--brand)]' : 'bg-muted-foreground/20',
                  )}
                />
              ))}
            </span>
            <span>
              {active} of {runLimit} runs active ·{' '}
              {available === 0
                ? 'All slots in use'
                : available + (available === 1 ? ' slot available' : ' slots available')}
            </span>
          </div>
        </header>
        <div className="timeline-toolbar">
          <div className="timeline-filters" role="group" aria-label="Run type">
            {(Object.keys(categories) as (keyof typeof categories)[]).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={kind === key}
                onClick={() => filter(key)}
              >
                {categories[key]}
              </button>
            ))}
          </div>
          {runs.length > 0 && (
            <div className="timeline-stats">
              <span>
                <strong>{numbers.format(runs.length)}</strong> {runs.length === 1 ? 'run' : 'runs'}{' '}
                shown
              </span>
              <span>
                <strong>{numbers.format(calls.length)}</strong>{' '}
                {calls.length === 1 ? 'model call' : 'model calls'}
              </span>
              {counts.length > 0 && (
                <span>
                  <strong>{numbers.format(total)}</strong>{' '}
                  {total === 1 ? 'reported token' : 'reported tokens'}
                </span>
              )}
              {!!calls.length && counts.length < calls.length && (
                <span>
                  {counts.length === 0
                    ? 'Token usage unavailable for these calls.'
                    : 'Only ' + counts.length + ' of ' + calls.length + ' calls reported usage.'}
                </span>
              )}
            </div>
          )}
        </div>
        {timeline.isPending ? (
          <p className="timeline-empty" role="status">
            <LoaderCircle className="size-5 animate-spin" /> Loading runs…
          </p>
        ) : timeline.isError ? (
          <div className="timeline-empty" role="alert">
            Couldn’t load the timeline.{' '}
            <Button variant="outline" onClick={() => void timeline.refetch()}>
              Retry
            </Button>
          </div>
        ) : (
          !runs.length && (
            <div className="timeline-empty">
              <Activity className="size-5" />{' '}
              {timeline.hasNextPage
                ? 'No matches in the loaded runs.'
                : 'No runs recorded here yet.'}
            </div>
          )
        )}
        <ol className="timeline-list">
          {runs.map((run) => {
            const board = run.kind === 'discussion' && boards.get(run.id)
            const thread = run.kind === 'thread' && chats.get(run.id)
            const title = board
              ? displayBrief(board, state.slackRequests).title
              : thread
                ? thread.title
                : run.kind === 'task'
                  ? tasks.get(run.id)?.title
                  : undefined
            if (!title) return null
            const label = board
              ? 'Board'
              : thread
                ? thread.source === 'web'
                  ? 'Chat'
                  : thread.source === 'slack'
                    ? 'Slack'
                    : 'Telegram'
                : 'Task'
            const elapsed = duration(run.startedAt, run.finishedAt)
            const models = [...new Set(run.calls.map((call) => call.model))]
            return (
              <li key={run.revision}>
                <details className="group">
                  <summary>
                    <span className="timeline-source">
                      <RunStatus run={run} />
                      <span>{label}</span>
                    </span>
                    <span className="timeline-message">
                      <strong className="line-clamp-2 text-sm text-foreground">{title}</strong>
                      <span className="block truncate">
                        {[
                          elapsed,
                          run.calls.length + (run.calls.length === 1 ? ' call' : ' calls'),
                          ...models,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                    <time dateTime={new Date(run.startedAt).toISOString()} className="tabular-nums">
                      {formatter.format(run.startedAt)}
                    </time>
                    <ChevronDown className="size-4 shrink-0 group-open:rotate-180" />
                  </summary>
                  <div className="timeline-details">
                    <div className="flex flex-wrap justify-between gap-x-2 gap-y-1 border-t pt-2 text-xs text-muted-foreground">
                      <code>Run {run.runId.slice(0, 8)}</code>
                      {run.finishedAt !== undefined && (
                        <span>Ended {formatter.format(run.finishedAt)}</span>
                      )}
                    </div>
                    <ol className="divide-y">
                      {run.calls.map((call, i) => (
                        <Call key={i} call={call} index={i} />
                      ))}
                    </ol>
                    {!run.calls.length && (
                      <p className="py-2 text-xs text-muted-foreground">No model call recorded.</p>
                    )}
                    <Button
                      variant="outline"
                      className="min-h-11"
                      onClick={() => {
                        if (run.kind === 'discussion') openBoard(run.id)
                        else if (run.kind === 'thread') openThread(run.id, run.runId)
                        else show(run)
                      }}
                    >
                      Open {board ? 'Board post' : thread ? 'conversation' : 'task'}{' '}
                      <ArrowUpRight />
                    </Button>
                    <OperationsLink domain="activity" target={{ kind: run.kind, id: run.id }}>
                      Work trace
                    </OperationsLink>
                  </div>
                </details>
              </li>
            )
          })}
        </ol>
        {timeline.hasNextPage && (
          <Button
            variant="outline"
            disabled={timeline.isFetchingNextPage}
            className="mt-4 min-h-11 w-full"
            onClick={() => void timeline.fetchNextPage()}
          >
            Load older runs
          </Button>
        )}
      </div>
      {selected && (
        <Panel title="Task run" close={() => show(undefined)}>
          {task?.work?.id === selected.runId ? (
            <TaskItem state={state} dispatch={dispatch} task={task} expandReport />
          ) : old ? (
            <Report state={state} work={old} previous expanded />
          ) : (
            <p>This report is no longer available.</p>
          )}
        </Panel>
      )}
    </section>
  )
}
