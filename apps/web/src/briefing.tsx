import { lazy, Suspense, useContext, useMemo, useState, type ReactNode } from 'react'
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
  MessagesSquare,
} from 'lucide-react'
import { describeAction, type Workspace } from '@piteser/core'
import { Button, Panel } from '@piteser/ui'
import { brief, itemTime, type BriefItem } from './brief.ts'
import { BotAvatar } from './bots.tsx'
import { OpenBoard } from './handoff.tsx'
import {
  boardStatus,
  channelName,
  mentionStatus,
  mentionSubject,
  researchTitle,
  senderKind,
  senderName,
} from './mention.ts'
import { MentionReview } from './mention-review.tsx'
import { TaskItem } from './tasks.tsx'
import { ApprovalCard, sourceLabel, type Dispatch, type Tool } from './tools.tsx'
import './briefing.css'

const Markdown = lazy(() => import('./markdown.tsx'))

type Props = {
  state: Workspace
  now: Date
  open: (key: Tool) => void
  dispatch: Dispatch
  select: (id: string) => void
  discuss: (text: string) => void
  activity: () => void
  composer: ReactNode
  recent: ReactNode
}

const groups = { following: 'Following up', handled: 'Handled' }
type Group = keyof typeof groups
type Selection = { kind: BriefItem['kind']; id: string }
const services = { github: 'GitHub', gmail: 'Gmail', notion: 'Notion' }

function timestamp(time: number, now: Date) {
  const date = new Date(time)
  return date.toDateString() === now.toDateString()
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function decision(item: BriefItem) {
  if (item.kind === 'mention') {
    const request = item.value
    return {
      source: 'Slack · ' + channelName(request),
      reason:
        request.research && (request.status === 'pending' || request.status === 'sent')
          ? researchTitle(request.research)
          : request.boardQueued
            ? boardStatus(request)
            : mentionStatus(request),
      title: senderName(request) + ' · ' + senderKind[request.sender],
      detail: mentionSubject(request),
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
    reason: 'Needs approval',
    prompt: 'What should I consider before approving this request?\n\n' + describeAction(action),
  }
  switch (action.kind) {
    case 'delegate':
      return { ...common, title: 'Delegate to ' + action.bot.name + '?', detail: action.title }
    case 'search':
      return { ...common, title: 'Search ' + services[action.service] + '?', detail: action.query }
    case 'task':
      return { ...common, title: 'Add this task?', detail: action.title }
    case 'memory':
      return { ...common, title: 'Remember this?', detail: action.text }
  }
}

function reviewTitle(item: BriefItem) {
  if (item.kind === 'mention') return 'Slack mention'
  if (item.kind === 'approval') return 'Review request'
  return item.value.work?.report ? 'Review report' : 'Review task'
}

function Decision({
  item,
  now,
  review,
  discuss,
}: Pick<Props, 'now' | 'discuss'> & { item: BriefItem; review: () => void }) {
  const { source, reason, title, detail, prompt } = decision(item)
  const openBoard = useContext(OpenBoard)
  const bot = item.kind === 'task' && item.value.work?.bot
  const snippet = detail?.slice(0, 480).toWellFormed()
  return (
    <article className="brief-decision" aria-label={title}>
      <button className="brief-source" onClick={review}>
        {item.kind === 'mention' ? (
          <AtSign className="size-4 text-fuchsia-700 dark:text-fuchsia-300" />
        ) : bot ? (
          <BotAvatar id={bot.id} name={bot.name} className="size-5 text-[11px]" />
        ) : (
          <ClipboardCheck className="size-4 text-muted-foreground" />
        )}
        <span className="truncate font-medium text-foreground">{source}</span>
        <span className="shrink-0">{reason}</span>
        <span className="brief-time ml-auto shrink-0 text-xs">
          {timestamp(itemTime(item), now)}
        </span>
        <ChevronRight className="size-3.5" />
      </button>
      {item.kind === 'mention' ? (
        <h2 className="flex items-center gap-2 text-lg leading-tight font-semibold tracking-[-.032em]">
          <bdi className="truncate">{senderName(item.value)}</bdi>
          <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-xs font-medium tracking-normal text-muted-foreground">
            {senderKind[item.value.sender]}
          </span>
        </h2>
      ) : (
        <h2 className="line-clamp-2 text-lg leading-tight font-semibold tracking-[-.032em]">
          {title}
        </h2>
      )}
      <p className="mt-1 line-clamp-2 text-[.9375rem] leading-snug">
        {snippet && item.kind === 'task' && item.value.work?.report ? (
          <Suspense fallback={snippet}>
            <Markdown text={snippet} preview />
          </Suspense>
        ) : (
          snippet
        )}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-x-2">
        <button className="brief-review" onClick={review}>
          <span>
            {item.kind === 'mention' ? 'Review mention' : reviewTitle(item)}
            <ArrowRight className="size-4" />
          </span>
        </button>
        {item.kind === 'mention' && item.value.delegated && openBoard && (
          <Button
            className="min-h-11 rounded-full px-3 text-[.8125rem]"
            variant="ghost"
            onClick={() => openBoard('brief-' + item.value.id)}
          >
            Open on Board <ArrowUpRight />
          </Button>
        )}
        {prompt && (
          <Button
            className="min-h-11 rounded-full px-3 text-[.8125rem]"
            variant="ghost"
            onClick={() => discuss(prompt)}
          >
            Discuss
          </Button>
        )}
      </div>
    </article>
  )
}

function workLabel(item: BriefItem) {
  if (item.kind === 'mention') return mentionStatus(item.value)
  if (item.kind === 'approval')
    return item.value.status === 'completed' ? 'Completed' : 'In progress'
  if (item.value.done) return 'Done'
  switch (item.value.work?.status) {
    case 'running':
      return 'Working'
    case 'stopping':
      return 'Stopping'
    case 'cancelled':
      return 'Stopped'
    default:
      return 'Open'
  }
}

function workSummary(item: BriefItem) {
  if (item.kind === 'mention')
    return {
      finished: item.value.status === 'sent' || item.value.status === 'dismissed',
      owner: 'Slack · ' + channelName(item.value),
      title: mentionSubject(item.value),
    }
  if (item.kind === 'task')
    return {
      finished: item.value.done,
      owner: item.value.work?.bot.name ?? item.value.botName ?? 'Piteser',
      title: item.value.title,
    }
  // Approval history outlives a forgotten memory. Don't repeat its text on
  // the home screen, even when the original request is still inspectable.
  return {
    finished: item.value.status === 'completed',
    owner: sourceLabel[item.value.source],
    title:
      item.value.action.kind === 'memory' ? 'Saved a memory' : describeAction(item.value.action),
  }
}

function WorkRow({ item, show }: { item: BriefItem; show: () => void }) {
  const { finished, owner, title } = workSummary(item)
  return (
    <button onClick={show} className="brief-work-row">
      {finished ? (
        <Check className="mt-0.5 size-4 text-emerald-700 dark:text-emerald-300" />
      ) : (
        <span className="mt-1.5 mx-1 size-2 shrink-0 rounded-full bg-indigo-500 dark:bg-indigo-300" />
      )}
      <span className="min-w-0">
        <span className="block truncate text-xs text-muted-foreground">
          {owner} · {workLabel(item)}
        </span>
        <span className="mt-1 line-clamp-2 text-sm leading-snug font-medium">{title}</span>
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

export function Briefing({
  state,
  dispatch,
  now,
  open,
  select,
  discuss,
  composer,
  recent,
  activity,
}: Props) {
  const summary = useMemo(() => brief(state), [state])
  const { decisions, latest, following } = summary
  const label = latest && 'source' in latest ? sourceLabel[latest.source] : 'Slack'
  const subject =
    latest &&
    ('source' in latest
      ? latest.latestPrompt || latest.title
      : channelName(latest) + ' · ' + mentionStatus(latest))
  const tracked = decisions.length + following.length
  const [all, expand] = useState(false)
  const [group, show] = useState<Group | null>(null)
  const [current, inspect] = useState<Selection | null>(null)
  const hour = now.getHours()
  const greeting = hour < 12 ? 'Good morning.' : hour < 18 ? 'Good afternoon.' : 'Good evening.'
  const choose = (item: BriefItem) => inspect({ kind: item.kind, id: item.value.id })
  const close = () => {
    inspect(null)
    show(null)
  }
  const selected = current && findItem(state, current)
  const sourceId = selected?.kind === 'approval' && selected.value.threadId
  const source = sourceId && state.threads.find((thread) => thread.id === sourceId)
  return (
    <section aria-label="Private briefing" className="briefing">
      <div className="brief-stage">
        <div className="brief-feed">
          <div className="brief-greeting">
            <h1>{greeting}</h1>
            <p className="mt-1.5 text-sm text-muted-foreground" role="status">
              {!tracked && 'What would you like me to take on?'}
              {following.length > 0 &&
                'I’m tracking ' + tracked + (tracked === 1 ? ' item. ' : ' items. ')}
              {decisions.length > 0 && (
                <strong className="font-medium text-foreground">
                  {decisions.length === 1
                    ? 'One decision needs you.'
                    : decisions.length + ' decisions need you.'}
                </strong>
              )}
            </p>
          </div>
          {latest && (
            <button
              className="brief-activity"
              aria-label="Channel activity"
              aria-description={label + ' · ' + subject}
              onClick={activity}
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-full">
                <MessagesSquare className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{label} activity</span>
                <span className="block truncate text-xs">{subject}</span>
              </span>
              <span className="brief-time text-xs tabular-nums">
                {timestamp(latest.updatedAt, now)}
              </span>
              <ChevronRight className="size-4" />
            </button>
          )}
          {(all ? decisions : decisions.slice(0, 2)).map((item) => (
            <Decision
              key={item.kind + item.value.id}
              item={item}
              now={now}
              review={() => choose(item)}
              discuss={discuss}
            />
          ))}
          {decisions.length > 2 && (
            <Button
              className="h-11 w-full"
              variant="ghost"
              aria-expanded={all}
              onClick={() => expand(!all)}
            >
              {all ? 'Show fewer decisions' : 'Show all ' + decisions.length + ' decisions'}
            </Button>
          )}
          {recent}
        </div>
        <aside className="brief-rail" aria-label="Work status">
          {(['following', 'handled'] as const).map((name) => (
            <div className="brief-group" key={name}>
              <button
                aria-label={groups[name]}
                aria-description={String(summary[name].length)}
                className="brief-group-title"
                onClick={() => show(name)}
              >
                {name === 'following' ? (
                  <Activity className="size-4 text-indigo-600 dark:text-indigo-300" />
                ) : (
                  <CheckCheck className="size-4 text-emerald-700 dark:text-emerald-300" />
                )}
                {groups[name]}
                <span className="text-muted-foreground tabular-nums">{summary[name].length}</span>
                <ChevronRight className="brief-chevron size-3.5 text-muted-foreground" />
              </button>
              <div className="brief-samples">
                {summary[name].slice(0, 3).map((item) => (
                  <WorkRow key={item.kind + item.value.id} item={item} show={() => choose(item)} />
                ))}
                {!summary[name].length && (
                  <p className="pb-3 text-[.8125rem] text-muted-foreground">
                    {name === 'following'
                      ? 'No work in progress.'
                      : 'Completed work will appear here.'}
                  </p>
                )}
              </div>
            </div>
          ))}
        </aside>
        <div className="brief-dock composer-wrap">{composer}</div>
      </div>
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
            <TaskItem state={state} task={selected.value} dispatch={dispatch} expandReport />
          ) : (
            <ApprovalCard state={state} item={selected.value} dispatch={dispatch} />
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
        group && (
          <Panel title={groups[group]} close={close}>
            {summary[group].length ? (
              <div className="divide-y">
                {summary[group].map((item) => (
                  <WorkRow key={item.kind + item.value.id} item={item} show={() => choose(item)} />
                ))}
              </div>
            ) : (
              <p className="py-5 text-sm text-muted-foreground">
                {group === 'following'
                  ? 'No open tasks or searches.'
                  : 'Completed tasks and approved actions will appear here.'}
              </p>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                variant="outline"
                className="h-11 grow"
                onClick={() => {
                  close()
                  open('tasks')
                }}
              >
                Tasks
              </Button>
              <Button
                variant="outline"
                className="h-11 grow"
                onClick={() => {
                  close()
                  open('approvals')
                }}
              >
                Approvals
              </Button>
            </div>
          </Panel>
        )
      )}
    </section>
  )
}
