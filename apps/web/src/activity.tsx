import { useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  AtSign,
  ChevronLeft,
  ChevronRight,
  History,
  LockKeyhole,
  MessageSquare,
  Paperclip,
  Search,
  Send,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react'
import type { InboxFocus, ThreadSummary, Workspace } from '@piteser/core'
import { Button, cn, Panel } from '@piteser/ui'
import { api } from './api.ts'
import { Conversation } from './chat.tsx'
import { Briefing } from './briefing.tsx'
import {
  boardStatus,
  channelName,
  followupLabel,
  inboxMentions,
  intentLabel,
  mentionStatus,
  mentionPreview,
  mentionText,
  mentionTitle,
  researchTitle,
  senderKind,
  senderName,
} from './mention.ts'
import { AutomaticReplies, MentionReview } from './mention-review.tsx'
import { SlackMonitoring } from './slack-monitoring.tsx'
import { type Edit } from './sidebar.tsx'
import { sourceLabel, type Dispatch, type Tool } from './tools.tsx'

import type { ProjectKey } from '@piteser/core'
import { ProjectFilter } from './project-filter.tsx'

type Props = {
  visible: Workspace
  project: ProjectKey | undefined
  changeProject: (project?: ProjectKey) => void
  supplements?: ReactNode
  focus?: InboxFocus | undefined
  state: Workspace
  selected: ThreadSummary | undefined
  select: (id: string) => void
  edit: (value: Edit) => void
  discuss: (text: string) => void
  dispatch: Dispatch
  open: (value: Tool) => void
  draft: string | undefined
  back: () => void
  close: () => void
}

const filters = ['All', 'Slack', 'Telegram'] as const
const time = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

function description(filter: (typeof filters)[number], state: Workspace) {
  if (filter === 'Slack' && state.slackDecisions && state.slackAgentReplies)
    return 'Piteser answers direct read-only bot questions in joined internal channels. Manage this in Automatic replies.'
  if (filter === 'Slack' && state.slackDecisions)
    return state.slackWorkspaceReplies
      ? 'Workspace replies are on. Piteser posts fixed replies and keeps Board work private.'
      : 'Review Slack requests here. Manage workspace and sender rules in Automatic replies.'
  if (filter === 'Slack' && state.slackAutoBoard)
    return 'Piteser starts private Board research for actionable mentions. You approve any reply to those requests.'
  return state.slackRequests
    ? 'Your Slack mentions, direct messages and Telegram bot exchanges.'
    : 'Your Slack and Telegram bot exchanges, separate from private chats.'
}

function quote(text: string) {
  // Bound the formatted excerpt, including the extra prefixes on blank lines.
  const formatted = '> ' + text.replaceAll('\n', '\n> ')
  return formatted.length > 4000 ? formatted.slice(0, 3999).toWellFormed() + '…' : formatted
}

function ChannelHistory({
  selected,
  state,
  back,
  close,
  dispatch,
  discuss,
  open,
  edit,
  draft,
}: Props & { selected: ThreadSummary }) {
  const label = sourceLabel[selected.source]
  const thread = useQuery({
    queryKey: ['thread', selected.id],
    queryFn: ({ signal }) => api.thread(selected.id, signal),
  })
  const turn = thread.data?.turns.at(-1)
  // The prompt is a visible, editable quotation in a *new web chat*. The
  // private composer never binds a reply to a transport conversation ID.
  const question =
    draft ||
    (turn && turn.status !== 'running' && !selected.running
      ? [
          'Help me follow up on this ' + label + ' exchange.',
          turn.prompt && 'Message\n' + quote(turn.prompt),
          turn.reply && 'Piteser\n' + quote(turn.reply),
        ]
          .filter(Boolean)
          .join('\n\n')
      : '')
  return (
    <>
      <header className="reading-column flex min-h-14 shrink-0 items-center gap-1">
        <Button aria-label="Back to activity" size="icon" variant="ghost" onClick={back}>
          <ChevronLeft className="size-6" />
        </Button>
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold">{label} history</h1>
        <Button
          size="icon"
          variant="ghost"
          aria-label="Channel files"
          title="Channel files"
          onClick={() => open('channel-files')}
        >
          <Paperclip className="size-[19px]" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label="Delete saved exchange"
          title="Delete saved exchange"
          disabled={selected.running}
          onClick={() => edit({ action: 'delete', room: selected })}
        >
          <Trash2 className="size-[18px]" />
        </Button>
        <Exit close={close} />
      </header>
      <Conversation
        key={selected.id}
        state={state}
        threadId={selected.id}
        botId={selected.botId ?? 'piteser'}
        turns={thread.data?.turns}
        live={undefined}
        dispatch={dispatch}
        retry={thread.isError ? () => void thread.refetch() : undefined}
      />
      <div className="reading-column mb-2 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t pt-2">
        <p className="min-w-28 flex-1 text-xs leading-relaxed text-muted-foreground">
          {draft
            ? 'You have an unsent draft from before the update.'
            : 'Opens a draft. Nothing is sent to ' + label + '.'}
        </p>
        <Button
          variant="secondary"
          className="h-11 rounded-full"
          disabled={!question || (!draft && (thread.isError || thread.isFetching))}
          onClick={() => discuss(question)}
        >
          <LockKeyhole /> {draft ? 'Resume privately' : 'Discuss privately'}
        </Button>
      </div>
    </>
  )
}

function Exit({ close }: { close: () => void }) {
  return (
    <Button aria-label="Close inbox" size="icon" variant="ghost" onClick={close}>
      <X className="size-5" />
    </Button>
  )
}

export function Inbox(props: Props) {
  const { state, selected, close, dispatch, select, open, discuss } = props
  const [activity, setActivity] = useState(
    () => !props.focus && sessionStorage.getItem('inbox-history') === '1',
  )
  function show(enabled: boolean) {
    if (enabled) sessionStorage.setItem('inbox-history', '1')
    else sessionStorage.removeItem('inbox-history')
    setActivity(enabled)
  }
  const history = activity || !!selected
  return (
    <section aria-label="Inbox" className="flex min-h-0 flex-1 flex-col">
      {!selected && (
        <header className="reading-column flex min-h-14 shrink-0 items-center gap-1">
          {history && (
            <Button
              aria-label="Back to inbox"
              size="icon"
              variant="ghost"
              onClick={() => show(false)}
            >
              <ChevronLeft className="size-5" />
            </Button>
          )}
          <h1 className="min-w-0 flex-1 truncate text-lg font-semibold tracking-tight">
            {history ? 'Channel activity' : 'Inbox'}
          </h1>
          {!history && !!state.projects && (
            <ProjectFilter
              value={props.project}
              change={props.changeProject}
              label="Filter Inbox by project"
            />
          )}
          <Exit close={close} />
        </header>
      )}
      {history ? (
        <Activity
          {...props}
          back={() => {
            show(true)
            props.back()
          }}
        />
      ) : (
        <div className="inbox-content reading-column min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3">
          <Briefing
            key={props.project}
            mode="inbox"
            showDigest={!props.project}
            focus={props.focus}
            supplements={props.supplements}
            state={props.visible}
            taskState={state}
            dispatch={dispatch}
            select={select}
            open={open}
            discuss={discuss}
            activity={() => show(true)}
          />
        </div>
      )}
    </section>
  )
}

function Activity(props: Props) {
  const { state, selected, select } = props
  const [filter, setFilter] = useState<(typeof filters)[number]>('All')
  const [search, setSearch] = useState('')
  const [mentionId, inspect] = useState('')
  const [rules, manage] = useState(false)
  const mentions = useMemo(() => inboxMentions(state), [state])
  if (selected) return <ChannelHistory {...props} selected={selected} />
  const current = mentions.find((request) => request.id === mentionId)
  const query = search.trim().toLowerCase()
  const channels = [...state.threads.filter((item) => item.source !== 'web'), ...mentions]
  const visible = channels
    .filter((item) => {
      const label = 'source' in item ? sourceLabel[item.source] : 'Slack'
      if (filter !== 'All' && label !== filter) return false
      if (!query) return true
      const fields =
        'source' in item
          ? [item.title, item.latestPrompt, item.preview, label]
          : [
              mentionTitle(item),
              followupLabel(item),
              senderName(item),
              item.senderId,
              senderKind[item.sender],
              channelName(item),
              item.channelId,
              item.text,
              mentionText(item),
              item.followupContext,
              boardStatus(item),
              item.intent && intentLabel[item.intent],
              item.reply,
              mentionStatus(item),
              item.research && researchTitle(item.research),
              item.research?.summary,
              item.research?.nextStep,
              ...(item.research?.evidence?.map((source) => source.repo + '/' + source.path) ?? []),
            ]
      return fields.some((value) => value?.toLowerCase().includes(query))
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
  return (
    <section
      aria-label="Channel activity"
      className="reading-column inbox-activity flex min-h-0 flex-1 flex-col"
    >
      {filter === 'Slack' && state.slackMonitoring ? (
        <SlackMonitoring monitoring={state.slackMonitoring} dispatch={props.dispatch} />
      ) : (
        <p className="text-sm leading-relaxed text-muted-foreground">
          {description(filter, state)}
        </p>
      )}
      <div
        role="group"
        aria-label="Filter activity"
        className="my-2 flex shrink-0 flex-wrap items-center gap-1"
      >
        {filters.map((value) => (
          <Button
            key={value}
            className="h-11 rounded-full px-2.5"
            variant={value === filter ? 'secondary' : 'ghost'}
            aria-pressed={filter === value}
            onClick={() => setFilter(value)}
          >
            {value}
          </Button>
        ))}
        {state.slackRules && (
          <Button
            aria-label="Automatic replies"
            title="Automatic replies"
            className="ml-auto h-11 min-w-11 rounded-full px-2"
            variant="ghost"
            onClick={() => manage(true)}
          >
            <SlidersHorizontal />
            <span className="activity-filter-label">Replies</span>
          </Button>
        )}
      </div>
      {channels.length > 0 && (
        <div className="relative mb-2">
          <Search className="pointer-events-none absolute top-3 left-3 size-5 text-muted-foreground" />
          <input
            aria-label="Search activity"
            type="search"
            className="field h-11 pl-10"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search activity"
          />
        </div>
      )}
      <div className="min-h-0 flex-1 divide-y overflow-y-auto overscroll-contain pb-3">
        {!visible.length && (
          <div
            role="status"
            className="flex flex-col items-center gap-2 py-8 text-center text-sm text-muted-foreground"
          >
            <History className="size-6" />
            {query
              ? 'No matching exchanges.'
              : filter === 'All'
                ? 'No channel activity yet.'
                : 'No ' + filter + ' activity yet.'}
          </div>
        )}
        {visible.map((item) => {
          const mention = !('source' in item)
          const followup = mention ? followupLabel(item) : undefined
          const label = mention ? 'Slack · ' + channelName(item) : sourceLabel[item.source]
          const subject = mention ? mentionPreview(item) : item.latestPrompt || item.title
          const slack = mention || item.source === 'slack'
          const Icon = mention ? AtSign : slack ? MessageSquare : Send
          return (
            <button
              type="button"
              key={(mention ? 'mention:' : 'thread:') + item.id}
              className="flex w-full items-center gap-3 py-3 text-left hover:bg-secondary"
              onClick={() => (mention ? inspect(item.id) : select(item.id))}
              aria-label={
                mention
                  ? 'Open ' +
                    mentionTitle(item) +
                    ' ' +
                    senderName(item) +
                    ' in ' +
                    channelName(item) +
                    ' · ' +
                    mentionText(item).slice(0, 240).toWellFormed()
                  : 'Open ' + label + ' activity ' + subject
              }
            >
              <span
                className={cn(
                  'grid size-10 shrink-0 place-items-center rounded-full',
                  slack
                    ? 'bg-fuchsia-500/10 text-fuchsia-700 dark:text-fuchsia-300'
                    : 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
                )}
              >
                <Icon className="size-[18px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center justify-between gap-x-1 text-xs text-muted-foreground">
                  <span>{label}</span>
                  <time dateTime={new Date(item.updatedAt).toISOString()}>
                    {time.format(item.updatedAt)}
                  </time>
                </span>
                <span className="mt-1 block truncate text-[15px] font-medium">{subject}</span>
                {followup && (
                  <span className="block text-xs text-indigo-700 dark:text-indigo-300">
                    {followup}
                  </span>
                )}
                <span className="block truncate text-sm text-muted-foreground">
                  {mention
                    ? [
                        mentionStatus(item),
                        boardStatus(item),
                        item.research && !item.resolved && researchTitle(item.research),
                        senderKind[item.sender],
                        senderName(item),
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : item.running
                      ? 'Working…'
                      : item.preview}
                </span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </button>
          )
        })}
      </div>
      {mentionId && (
        <Panel title={current ? mentionTitle(current) : 'Slack request'} close={() => inspect('')}>
          {current ? (
            <MentionReview
              key={current.id}
              state={state}
              request={current}
              dispatch={props.dispatch}
            />
          ) : (
            <p role="status">This mention is no longer available.</p>
          )}
        </Panel>
      )}
      {rules && (
        <Panel title="Automatic replies" close={() => manage(false)}>
          <AutomaticReplies state={state} dispatch={props.dispatch} />
        </Panel>
      )}
    </section>
  )
}
