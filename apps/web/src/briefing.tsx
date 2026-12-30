import { lazy, Suspense, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  AtSign,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  Clock3,
  CalendarClock,
  Sunrise,
  Undo2,
  ListOrdered,
  MessagesSquare,
} from 'lucide-react'
import {
  boardReviewDue,
  describeAction,
  inboxKey,
  inboxTarget,
  needsSlackCheck,
  priority,
  projectNames,
  slackCheckClosed,
  taskGraph,
  type TaskGraph,
  type InboxFocus,
  type InboxRecord,
  type Workspace,
} from '@piteser/core'
import { decisionWork } from '@piteser/core/operations/work'
import { OperationsLink } from './operations-link.tsx'
import { Button, Menu, Panel } from '@piteser/ui'
import { brief, itemTime, type BriefItem } from './brief.ts'
import { BotAvatar } from './bots.tsx'
import { AgentDiscussion } from './agent-discussion.tsx'
import { Questions } from './workflows.tsx'
import { MorningDigest } from './notification-preferences.tsx'
import { OpenBoard } from './handoff.tsx'
import {
  boardStatus,
  channelName,
  followupLabel,
  inboxMentions,
  mentionStatus,
  mentionPreview,
  mentionTitle,
  researchTitle,
  senderKind,
  senderName,
} from './mention.ts'
import { MentionReview } from './mention-review.tsx'
import { TaskItem } from './tasks.tsx'
import { ApprovalCard, sourceLabel, type Dispatch, type Tool } from './tools.tsx'
import './briefing.css'

const Markdown = lazy(() => import('./markdown.tsx'))

export type ReviewProps = {
  state: Workspace
  dispatch: Dispatch
  select: (id: string) => void
  discuss: (text: string) => void
}

type Props = ReviewProps &
  (
    | { mode: 'home'; split: boolean; showAll: () => void; results: ReactNode }
    | {
        mode: 'inbox'
        open: (key: Tool) => void
        activity: () => void
        supplements?: ReactNode
        showDigest?: boolean
        focus?: InboxFocus | undefined
        taskState?: Workspace
      }
  )

const groups = { following: 'Following up', snoozed: 'Snoozed', handled: 'Handled' }
type Group = keyof typeof groups
type Selection = InboxFocus
const services = { github: 'GitHub', gmail: 'Gmail', notion: 'Notion' }

// A snooze can expire without a revision. Schedule only the next wake-up,
// including when this is the badge on a device with the Inbox closed.
export function useBrief(state: Workspace) {
  const [wake, setWake] = useState(0)
  const summary = useMemo(() => brief(state, Math.max(Date.now(), wake)), [state, wake])
  useEffect(() => {
    const due = summary.nextWake
    if (!due) return
    const timer = setTimeout(
      () => setWake(Date.now()),
      Math.min(2_147_483_647, Math.max(1, due - Date.now())),
    )
    return () => clearTimeout(timer)
  }, [summary])
  return {
    ...summary,
    actionable:
      summary.decisions.length +
      (state.questions?.length ?? 0) +
      (state.memoryConflicts?.length ?? 0),
  }
}

function snoozeUntil(when: 'hour' | 'tomorrow' | 'monday') {
  const date = new Date()
  if (when === 'hour') return date.getTime() + 3_600_000
  const days = when === 'tomorrow' ? 1 : 7 - ((date.getDay() + 6) % 7)
  date.setDate(date.getDate() + days)
  return date.setHours(9, 0, 0, 0)
}

function Snooze({
  item,
  record,
  dispatch,
}: {
  item: BriefItem
  record: InboxRecord | undefined
  dispatch: Dispatch
}) {
  if (priority(item) === 0) return null
  const snooze = (when: Parameters<typeof snoozeUntil>[0]) =>
    void dispatch({ type: 'inbox.snooze', ...inboxTarget(item, record), until: snoozeUntil(when) })
  return (
    <Menu
      trigger={
        <Button
          size="icon"
          variant="ghost"
          className="ml-auto size-11 rounded-full text-muted-foreground"
          aria-label="Snooze"
        >
          <Clock3 />
        </Button>
      }
      items={[
        { label: 'In one hour', icon: <Clock3 />, onSelect: () => snooze('hour') },
        { label: 'Tomorrow at 9 AM', icon: <Sunrise />, onSelect: () => snooze('tomorrow') },
        { label: 'Next Monday at 9 AM', icon: <CalendarClock />, onSelect: () => snooze('monday') },
      ]}
    />
  )
}

function Restore({
  item,
  record,
  dispatch,
}: {
  item: BriefItem
  record: InboxRecord
  dispatch: Dispatch
}) {
  const [busy, setBusy] = useState(false)
  if (!record.snooze) return null
  const until = new Date(record.snooze.until)
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 pl-5 text-xs text-muted-foreground">
      <time dateTime={until.toISOString()}>
        {until.toLocaleString(undefined, {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        })}
      </time>
      <Button
        variant="outline"
        className="min-h-11 rounded-full"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          await dispatch({ type: 'inbox.restore', ...inboxTarget(item, record) })
          setBusy(false)
        }}
      >
        <Undo2 /> Restore
      </Button>
    </div>
  )
}

function timestamp(time: number, now: Date) {
  const date = new Date(time)
  return date.toDateString() === now.toDateString()
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function decision(item: BriefItem, record?: InboxRecord) {
  if (item.kind === 'mention') {
    const request = item.value
    const board = boardReviewDue(item.assignment, request, record) ? item.assignment : undefined
    return {
      source: 'Slack · ' + channelName(request),
      reason:
        needsSlackCheck(request) || request.status === 'failed'
          ? mentionStatus(request)
          : board?.status === 'failed'
            ? 'Board run failed'
            : board?.status === 'cancelled'
              ? 'Board run stopped'
              : board?.status === 'completed' && slackCheckClosed(request)
                ? 'Review findings'
                : request.research &&
                    !request.resolved &&
                    (request.status === 'pending' || slackCheckClosed(request))
                  ? researchTitle(request.research)
                  : request.boardQueued
                    ? boardStatus(request)
                    : mentionStatus(request),
      title: senderName(request) + ' · ' + senderKind[request.sender],
      detail: mentionPreview(request),
      prompt: undefined,
    }
  }
  if (item.kind === 'task') {
    const { title, work } = item.value
    const failed = work?.status === 'failed'
    return {
      source: work?.bot.name,
      reason: failed ? 'Run failed' : 'Report ready',
      title,
      detail: work?.error ?? work?.report,
      prompt: failed
        ? 'How should we handle this failed task?\n\n' + title + '\n' + (work.error ?? '')
        : 'Help me review this report for “' + title + '”.\n\n' + (work?.report ?? ''),
    }
  }
  const { action, source } = item.value
  const common = {
    source: sourceLabel[source],
    reason: item.value.status === 'failed' ? 'Search interrupted' : 'Needs approval',
    prompt: 'What should I consider before approving this request?\n\n' + describeAction(action),
  }
  switch (action.kind) {
    case 'delegate':
      return { ...common, title: 'Delegate to ' + action.bot.name + '?', detail: action.title }
    case 'search':
      if (item.value.status === 'failed')
        return {
          ...common,
          title: services[action.service] + ' search failed',
          detail: action.query,
          prompt: undefined,
        }
      return { ...common, title: 'Search ' + services[action.service] + '?', detail: action.query }
    case 'task':
      return { ...common, title: 'Add this task?', detail: action.title }
    case 'memory':
      return { ...common, title: 'Remember this?', detail: action.text }
  }
}

function reviewTitle(item: BriefItem) {
  if (item.kind === 'mention') return mentionTitle(item.value)
  if (item.kind === 'approval')
    return item.value.status === 'failed' ? 'Review search' : 'Review request'
  return item.value.work?.report ? 'Review report' : 'Review task'
}

function Decision({
  item,
  featured,
  compact,
  review,
  discuss,
  dispatch,
  record,
  enabled,
}: Pick<Props, 'discuss' | 'dispatch'> & {
  item: BriefItem
  review: () => void
  featured: boolean
  compact: boolean
  record: InboxRecord | undefined
  enabled: boolean
}) {
  const { source, reason, title, detail, prompt } = decision(item, record)
  const project = item.kind === 'mention' ? item.assignment?.project : item.value.project
  const openBoard = useContext(OpenBoard)
  const bot = item.kind === 'task' && item.value.work?.bot
  const followup = item.kind === 'mention' && followupLabel(item.value)
  const work = featured && decisionWork(item)
  const snippet = detail?.slice(0, 480).toWellFormed()
  if (compact) {
    return (
      <button type="button" className="brief-work-row brief-next" onClick={review}>
        <CircleAlert className="size-4 text-[var(--brand)]" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">
            {item.kind === 'task' ? title : snippet || title}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {project && projectNames[project] + ' · '}
            {source} · {item.kind !== 'task' && title + ' · '}
            {reason}
          </span>
        </span>
        <ChevronRight className="size-4 text-muted-foreground" />
      </button>
    )
  }
  return (
    <article className="brief-decision" aria-label={title} data-priority={priority(item, record)}>
      <button className="block w-full text-left" onClick={review}>
        <span className="brief-source">
          {item.kind === 'mention' ? (
            <AtSign className="size-4 text-[var(--brand)]" />
          ) : bot ? (
            <BotAvatar id={bot.id} name={bot.name} className="size-5 text-[11px]" />
          ) : (
            <ClipboardCheck className="size-4 text-muted-foreground" />
          )}
          <span className="truncate font-medium text-foreground">
            {project && projectNames[project] + ' · '}
            {source}
          </span>
          <span className="brief-reason">{reason}</span>
          <span className="brief-time ml-auto shrink-0 text-xs">
            {timestamp(itemTime(item), new Date())}
          </span>
          <ChevronRight className="size-3.5" />
        </span>
        {item.kind === 'mention' ? (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base leading-tight font-semibold tracking-tight">
            <bdi className="max-w-full truncate">{senderName(item.value)}</bdi>
            <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-xs font-medium tracking-normal text-muted-foreground">
              {senderKind[item.value.sender]}
            </span>
            {followup && (
              <span className="text-xs font-medium tracking-normal text-[var(--brand)]">
                {followup}
              </span>
            )}
          </span>
        ) : (
          <span className="line-clamp-2 text-base leading-tight font-semibold tracking-tight">
            {title}
          </span>
        )}
        <span className="mt-0.5 line-clamp-2 text-sm leading-snug">
          {snippet && item.kind === 'task' && item.value.work?.report ? (
            <Suspense fallback={snippet}>
              <Markdown text={snippet} preview />
            </Suspense>
          ) : (
            snippet
          )}
        </span>
      </button>
      {featured && item.kind === 'mention' && item.value.delegated && (
        <div className="mt-3">
          <AgentDiscussion id={'brief-' + item.value.id} />
        </div>
      )}
      <div className="brief-actions mt-1 flex flex-wrap items-center gap-x-1">
        <button className="brief-review" onClick={review}>
          <span>
            {item.kind === 'mention'
              ? followup
                ? 'Review follow-up'
                : 'Review mention'
              : reviewTitle(item)}
            <ArrowRight className="size-4" />
          </span>
        </button>
        {item.kind === 'mention' && item.value.delegated && openBoard && (
          <Button
            aria-label="Open on Board"
            className="min-h-11 rounded-full px-3 text-[.8125rem]"
            variant="ghost"
            onClick={() => openBoard('brief-' + item.value.id)}
          >
            <span>
              <span className="board-verb">Open on </span>Board
            </span>
            <ArrowUpRight />
          </Button>
        )}
        {prompt && item.kind !== 'mention' && !item.value.project && (
          <Button
            className="min-h-11 rounded-full px-3 text-[.8125rem]"
            variant="ghost"
            onClick={() => discuss(prompt)}
          >
            Discuss
          </Button>
        )}
        {work && (
          <OperationsLink domain="work" target={work}>
            Inspect work
          </OperationsLink>
        )}
        {enabled && <Snooze item={item} dispatch={dispatch} record={record} />}
      </div>
    </article>
  )
}

function workLabel(item: BriefItem, graph: TaskGraph) {
  if (item.kind === 'mention') {
    if (item.assignment?.status === 'running' || item.assignment?.status === 'stopping')
      return 'Board working'
    if (item.value.boardQueued) return 'Queued for Board'
    if (item.value.research?.status === 'running') return 'Searching projects'
    return mentionStatus(item.value)
  }
  if (item.kind === 'approval')
    return item.value.status === 'completed' ? 'Completed' : 'In progress'
  if (item.value.done) return 'Done'
  if (graph.blocked(item.value)) return 'Blocked'
  switch (item.value.work?.status) {
    case 'running':
      return 'Working'
    case 'stopping':
      return 'Stopping'
    case 'cancelled':
      return 'Stopped'
    default:
      return 'Ready'
  }
}

function workSummary(item: BriefItem) {
  if (item.kind === 'mention')
    return {
      owner: ['Slack', channelName(item.value), followupLabel(item.value)]
        .filter(Boolean)
        .join(' · '),
      title: mentionPreview(item.value),
    }
  if (item.kind === 'task')
    return {
      owner: item.value.work?.bot.name ?? item.value.botName ?? 'Piteser',
      title: item.value.title,
    }
  // Approval history outlives a forgotten memory. Don't repeat its text on
  // the home screen, even when the original request is still inspectable.
  return {
    owner: sourceLabel[item.value.source],
    title:
      item.value.action.kind === 'memory'
        ? item.value.status === 'completed'
          ? 'Saved a memory'
          : 'Save a memory'
        : describeAction(item.value.action),
  }
}

function WorkRow({
  item,
  record,
  group,
  graph,
  show,
}: {
  item: BriefItem
  record: InboxRecord | undefined
  group: Group
  graph: TaskGraph
  show: () => void
}) {
  const { owner, title } = workSummary(item)
  const project = item.kind === 'mention' ? item.assignment?.project : item.value.project
  return (
    <button onClick={show} className="brief-work-row">
      {group === 'handled' && item.kind === 'mention' && item.value.assessment ? (
        <ClipboardCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      ) : group === 'handled' ? (
        <Check className="mt-0.5 size-4 text-[var(--positive)]" />
      ) : (
        <span className="mt-1.5 mx-1 size-2 shrink-0 rounded-full bg-[var(--brand)]" />
      )}
      <span className="min-w-0">
        <span className="block truncate text-xs text-muted-foreground">
          {project && projectNames[project] + ' · '}
          {owner} · {group === 'snoozed' ? decision(item, record).reason : workLabel(item, graph)}
        </span>
        <span className="line-clamp-2 text-sm leading-snug font-medium">{title}</span>
      </span>
    </button>
  )
}

function findItem(state: Workspace, selected: Selection): BriefItem | undefined {
  if (selected.kind === 'mention') {
    const value = state.slackRequests?.find((request) => request.id === selected.id)
    if (value) return { kind: 'mention', value }
  } else if (selected.kind === 'task') {
    const value = state.tasks.find((task) => task.id === selected.id)
    if (value) return { kind: 'task', value }
  } else {
    const value = state.approvals.find((approval) => approval.id === selected.id)
    if (value) return { kind: 'approval', value }
  }
}

export function Briefing(props: Props) {
  const { state, dispatch, select, discuss } = props
  const inbox = useMemo(() => ({ ...state, slackRequests: inboxMentions(state) }), [state])
  const summary = useBrief(inbox)
  // A project filter can hide a prerequisite of a legacy personal task.
  // Inspect and validate a selected task against the full dependency graph.
  const taskState = props.mode === 'inbox' && props.taskState ? props.taskState : state
  const graph = useMemo(() => taskGraph(taskState.tasks), [taskState.tasks])
  const { decisions, latest, actionable } = summary
  const subject =
    latest &&
    ('source' in latest
      ? latest.latestPrompt || latest.title
      : channelName(latest) + ' · ' + mentionStatus(latest))
  const [group, show] = useState<Group | null>(null)
  const [current, inspect] = useState<Selection | null>(() =>
    props.mode === 'inbox' ? (props.focus ?? null) : null,
  )
  const choose = (item: BriefItem) => inspect({ kind: item.kind, id: item.value.id })
  const close = () => {
    inspect(null)
    show(null)
  }
  const selected = current && findItem(inbox, current)
  const sourceId = selected?.kind === 'approval' && selected.value.threadId
  const source = sourceId && state.threads.find((thread) => thread.id === sourceId)
  const home = props.mode === 'home' && !props.split
  const cards = props.mode === 'inbox' ? decisions : home ? decisions.slice(0, 3) : []
  const [more, expand] = useState(false)
  const following = summary.following
  const memoryCount = state.memoryConflicts?.length ?? 0
  return (
    <>
      {props.mode === 'inbox' && (
        <button
          className="brief-group-title border-b"
          aria-label="Channel activity"
          aria-description={subject}
          onClick={props.activity}
        >
          <MessagesSquare className="size-4 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block">Channel activity</span>
            <span className="block truncate text-xs font-normal text-muted-foreground">
              {subject || 'Slack and Telegram history'}
            </span>
          </span>
          <ChevronRight className="size-4 text-muted-foreground" />
        </button>
      )}
      {props.mode === 'inbox' && !!actionable && (
        <details className="brief-ranking">
          <summary>
            <span className="font-semibold text-foreground">Needs you · {actionable}</span>
            <ListOrdered className="ml-auto size-4" /> How it’s sorted
          </summary>
          <p>
            Unconfirmed deliveries come first, then failures and approvals, reports, and other
            requests. Each group shows the newest first. Questions and memory changes also count as
            decisions. Unread results are separate. New outcomes wake snoozed items.
          </p>
        </details>
      )}
      {(home ? actionable > 0 : cards.length > 0) && (
        <div className="brief-decisions">
          {home && (
            <div className="brief-heading">
              <h2>Needs you</h2>
              <span className="brief-count">{actionable}</span>
              {actionable > 1 && (
                <button
                  type="button"
                  className="ml-auto inline-flex min-h-11 items-center gap-1 px-2 text-sm font-medium text-[var(--brand)]"
                  aria-label={'View all ' + actionable}
                  onClick={props.showAll}
                >
                  View all <ArrowUpRight className="size-4" />
                </button>
              )}
            </div>
          )}
          {cards.map((item, index) => (
            <Decision
              key={inboxKey(item)}
              item={item}
              featured={home}
              compact={home && index > 0}
              dispatch={dispatch}
              enabled={!!state.inbox}
              record={summary.records.get(inboxKey(item))}
              review={() => choose(item)}
              discuss={discuss}
            />
          ))}
          {home && <Questions state={state} dispatch={dispatch} />}
          {home && memoryCount > 0 && (
            <button
              type="button"
              className="brief-work-row brief-next text-sm font-medium"
              onClick={props.showAll}
            >
              <ClipboardCheck className="size-4 text-[var(--brand)]" />
              Review memory changes
              <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                {memoryCount}
              </span>
              <ChevronRight className="size-4 text-muted-foreground" />
            </button>
          )}
        </div>
      )}
      {home && (!!props.results || following.length > 0) && (
        <div className="home-results">
          {props.results}
          {following.length > 0 && (
            <section aria-label="Following up" className="min-w-0 py-1">
              <h3 className="flex items-center gap-2 px-1 pb-1">
                Following up
                <span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-xs text-indigo-700 tabular-nums dark:text-indigo-300">
                  {following.length}
                </span>
              </h3>
              {(more ? following : following.slice(0, 3)).map((item) => (
                <WorkRow
                  key={inboxKey(item)}
                  item={item}
                  group="following"
                  graph={graph}
                  record={summary.records.get(inboxKey(item))}
                  show={() => choose(item)}
                />
              ))}
              {following.length > 3 && (
                <Button
                  variant="ghost"
                  className="min-h-11 px-2 text-sm"
                  aria-expanded={more}
                  onClick={() => expand(!more)}
                >
                  {more ? 'Show fewer' : 'Show all ' + following.length + ' items'}
                </Button>
              )}
            </section>
          )}
        </div>
      )}
      {props.mode === 'inbox' && (
        <>
          {props.showDigest && <MorningDigest />}
          {props.supplements}
          {!decisions.length && !props.supplements && (
            <p
              role="status"
              className="flex min-h-20 items-center gap-2 text-sm text-muted-foreground"
            >
              <CheckCheck className="size-4 text-[var(--positive)]" />
              Nothing needs your review.
            </p>
          )}
          <div className="divide-y border-t">
            {(['following', 'snoozed', 'handled'] as const).map((name) => (
              <button
                key={name}
                aria-label={groups[name]}
                aria-description={String(summary[name].length)}
                className="brief-group-title"
                onClick={() => show(name)}
              >
                {name === 'snoozed' ? (
                  <Clock3 className="size-4 text-muted-foreground" />
                ) : name === 'following' ? (
                  <Activity className="size-4 text-[var(--brand)]" />
                ) : (
                  <CheckCheck className="size-4 text-[var(--positive)]" />
                )}
                {groups[name]}
                <span className="ml-auto text-sm text-muted-foreground tabular-nums">
                  {summary[name].length}
                </span>
                <ChevronRight className="size-4 text-muted-foreground" />
              </button>
            ))}
          </div>
        </>
      )}
      {current ? (
        <Panel title={selected ? reviewTitle(selected) : 'Work details'} close={close}>
          {group && (
            <Button variant="ghost" className="mb-2 h-11" onClick={() => inspect(null)}>
              <ChevronLeft /> Back to {groups[group]}
            </Button>
          )}
          {!selected ? (
            <p role="status" className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <CircleAlert className="size-4" /> This item is no longer available.
            </p>
          ) : selected.kind === 'mention' ? (
            <MentionReview
              key={selected.value.id}
              state={state}
              request={selected.value}
              dispatch={dispatch}
            />
          ) : selected.kind === 'task' ? (
            <TaskItem state={taskState} task={selected.value} dispatch={dispatch} expandReport />
          ) : (
            <ApprovalCard state={taskState} item={selected.value} dispatch={dispatch} />
          )}
          {source && (
            <Button
              variant="ghost"
              className="mt-2 h-11 w-full"
              onClick={() => {
                close()
                select(source.id)
              }}
            >
              Open original {sourceLabel[source.source]} chat <ArrowRight />
            </Button>
          )}
        </Panel>
      ) : (
        props.mode === 'inbox' &&
        group && (
          <Panel title={groups[group]} close={close}>
            {summary[group].length ? (
              <div className="divide-y">
                {summary[group].map((item) => (
                  <div key={inboxKey(item)}>
                    <WorkRow
                      item={item}
                      record={summary.records.get(inboxKey(item))}
                      group={group}
                      graph={graph}
                      show={() => choose(item)}
                    />
                    {group === 'snoozed' && (
                      <Restore
                        item={item}
                        record={summary.records.get(inboxKey(item))!}
                        dispatch={dispatch}
                      />
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="py-5 text-sm text-muted-foreground">
                {group === 'following'
                  ? 'No open tasks or searches.'
                  : group === 'snoozed'
                    ? 'No snoozed items. Use the clock on a request to come back to it later.'
                    : 'Completed tasks and approved actions will appear here.'}
              </p>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                variant="outline"
                className="h-11 grow"
                onClick={() => {
                  close()
                  props.open('tasks')
                }}
              >
                Tasks
              </Button>
              <Button
                variant="outline"
                className="h-11 grow"
                onClick={() => {
                  close()
                  props.open('approvals')
                }}
              >
                Approvals
              </Button>
            </div>
          </Panel>
        )
      )}
    </>
  )
}
