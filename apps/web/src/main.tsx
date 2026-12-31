import './configure.ts'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  RouterProvider,
  useNavigate,
} from '@tanstack/react-router'
import {
  CalendarDays,
  ChevronDown,
  Database,
  ListFilter,
  Pause,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import { z } from 'zod'
import { awsScope } from '@piteser/core/aws'
import { repositoryName } from '@piteser/core/github'
import {
  contentType,
  filter,
  grouping,
  period,
  periods,
  view,
  viewNames,
  type View,
  type Receipt,
} from '../contract.ts'
import { useEvents } from './data.ts'
import { Button, cn } from './components/ui/button.tsx'
import { Choice, Panel } from './components/ui/controls.tsx'
import { SidebarProvider, SidebarInset, useSidebar } from './components/ui/sidebar.tsx'
import { LocalEvents } from './components/local-events.tsx'
import { TimerSidebar, timerViews, type TimerSelection } from './components/timer-sidebar.tsx'
import { WorkspaceSidebar, type IngestionView } from './components/workspace-sidebar.tsx'
import { Providers } from './components/providers.tsx'
import { DevicePairing } from './components/device-pairing.tsx'
import { PageTitle } from './components/page-title.tsx'
import { Detail, MessageList } from './components/messages.tsx'
import { roomName } from './components/message-parts.tsx'
import { ContentPicker, GroupPicker } from './components/grouping.tsx'
import { Conversations } from './components/conversations.tsx'
import { roomKey, ConversationSidebar } from './components/chat-list.tsx'
import { isSection, section, type Section } from './sections.ts'
import { directoryAgent } from '../agents.ts'
import { WorkDashboard } from './work/dashboard.tsx'
import { Operations } from './components/operations.tsx'
import { usePersonalInbox } from './personal/inbox.ts'
import { useChatFocus, ChatProvider } from './personal/work.tsx'
import { TelegramPersonal } from './personal/workspace.tsx'
import { SlackPersonal } from './slack-personal/workspace.tsx'
import { ActivitySidebar } from './components/activity.tsx'
import { awsFilters, AwsCoverage } from './components/aws.tsx'
import { githubFilters } from './components/github.tsx'
import { notionFilters, NotionSidebar } from './components/notion.tsx'
import './styles.css'
import './messages.css'
import './work/work.css'

const searchSchema = z.object({
  source: view
    .or(z.enum(['personal', 'slack-personal']))
    .optional()
    .catch(undefined),
  target: awsScope.optional().catch(undefined),
  repo: repositoryName.optional().catch(undefined),
  root: z.guid().toLowerCase().optional().catch(undefined),
  range: period.optional().catch(undefined),
  kind: filter.optional().catch(undefined),
  group: grouping.optional().catch(undefined),
  content: contentType.optional().catch(undefined),
})
const rootRoute = createRootRoute()
const messages = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  validateSearch: searchSchema,
  component: Ingestion,
})
const providers = createRoute({
  getParentRoute: () => rootRoute,
  path: '/providers',
  validateSearch: z.object({ provider: z.enum(['codex', 'eopay']).optional().catch(undefined) }),
  component: () => <Workspace active="providers" />,
})
const personal = createRoute({
  getParentRoute: () => rootRoute,
  path: '/telegram-personal',
  beforeLoad: () => {
    throw redirect({ to: '/', search: { source: 'personal' }, replace: true })
  },
})
const workRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/work',
  validateSearch: z.object({
    view: z.enum(['requests', 'intake']).optional().catch(undefined),
    section: z
      .enum(['requests', 'discussion', 'agents', 'runs', 'sources', 'history'])
      .optional()
      .catch(undefined),
    id: z.coerce.number().int().positive().optional().catch(undefined),
  }),
  component: () => <Workspace active="work" />,
})
const operations = createRoute({
  getParentRoute: () => rootRoute,
  path: '/operations',
  validateSearch: z.object({
    tab: section.catch('agents'),
    agent: directoryAgent.optional().catch(undefined),
  }),
  component: OperationsRoute,
})
function OperationsRoute() {
  return <Workspace active={operations.useSearch().tab} />
}
const legacyMessages = createRoute({
  getParentRoute: () => rootRoute,
  path: '/messages',
  validateSearch: searchSchema,
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/', search, replace: true })
  },
})
const router = createRouter({
  routeTree: rootRoute.addChildren([
    messages,
    providers,
    personal,
    workRoute,
    operations,
    legacyMessages,
  ]),
})
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
const client = new QueryClient()
const ranges = period.options.map((value) => ({ value, label: periods[value].label }))
const allTime = { value: 'all', label: 'All time' } as const
const messageKinds = [
  { value: 'dm', label: 'Direct messages' },
  { value: 'mention', label: 'Mentions' },
] as const
const allMessages = { value: 'all', label: 'All messages' } as const
const files = { value: 'files', label: 'With files' } as const
const filters = {
  all: [
    { value: 'all', label: 'All events' },
    ...messageKinds,
    files,
    { value: 'timer', label: 'Timer events' },
    { value: 'manual', label: 'Manual events' },
    ...githubFilters,
    ...awsFilters,
    ...notionFilters,
  ],
  slack: [allMessages, ...messageKinds, files],
  telegram: [allMessages, files],
  aws: [{ value: 'all', label: 'All activity' }, ...awsFilters],
  github: [{ value: 'all', label: 'Timeline' }, ...githubFilters],
  notion: [{ value: 'all', label: 'All activity' }, ...notionFilters],
  timer: [],
  manual: [],
} as const
const speeds = [
  { value: '5', label: 'Every 5 seconds' },
  { value: '15', label: 'Every 15 seconds' },
  { value: '60', label: 'Every minute' },
  { value: '0', label: 'Paused' },
] as const

function Ingestion() {
  const { source: active = 'slack' } = messages.useSearch()
  const navigate = useNavigate()
  const { focus, select: setFocus } = useChatFocus()
  useEffect(() => {
    if (active !== 'personal') setFocus(undefined)
  }, [active, setFocus])
  return (
    <Workspace
      active={active}
      focus={focus}
      openChat={(version) => {
        setFocus(version)
        void navigate({ to: '/', search: { source: 'personal' } })
      }}
    />
  )
}

function Workspace({
  active,
  focus,
  openChat,
}: {
  active: IngestionView | 'work' | 'providers' | Section
  focus?: string | undefined
  openChat?: (version: string) => void
}) {
  const [help, setHelp] = useState(false)
  return (
    <>
      <WorkspaceSidebar active={active} onHelp={() => setHelp(true)} />
      <SidebarInset>
        {active === 'personal' ? (
          <TelegramPersonal focus={focus} />
        ) : active === 'slack-personal' ? (
          <SlackPersonal />
        ) : active === 'work' ? (
          <WorkDashboard />
        ) : active === 'providers' ? (
          <Providers />
        ) : isSection(active) ? (
          <Operations active={active} />
        ) : (
          <SourceFeed
            openChat={openChat}
            key={active}
            active={active}
            onHelp={() => setHelp(true)}
          />
        )}
      </SidebarInset>
      {help && (
        <Panel title="About Piteser" onClose={() => setHelp(false)}>
          <div className="prose">
            <p>
              Slack shows owner direct messages and app mentions. Slack Personal lets paired devices
              read channels, direct messages and threads through your own account. Telegram shows
              private bot messages from the owner. GitHub polls repositories and organizations using
              the signed-in gh CLI. AWS reads activity for configured profiles and regions using the
              AWS CLI. Notion reads shared pages and database entries using a read-only connection.
              Set <code>PITESER_NOTION_TOKEN</code> and list page or database IDs in{' '}
              <code>PITESER_NOTION_PAGES</code> or <code>PITESER_NOTION_DATABASES</code>. Set up the
              relevant connection in <code>.env</code>, run <code>npm run doctor</code> and start
              the listener with <code>npm start</code>.
            </p>
            <p>
              Manual records what you type. Timer records an event after a delay. The web server
              handles timers even when you close the tab. Overdue timers fire when it restarts.
            </p>
            <p>
              Manual and Timer stay local. Open Telegram Personal for your own account. Approve
              individual chats and review each send there. Auto-refresh reads the journal and cannot
              check the connection.
            </p>
            <p>
              Use Work to track outcomes. Open All requests to review requests before assigning them
              to work. You can create either from any recorded event. Changes never send a message.
            </p>
            <p>
              Providers checks the local Codex and claudeo sign-ins. Select a provider for setup
              instructions. Checking status never starts an agent or enables replies.
            </p>
          </div>
        </Panel>
      )}
    </>
  )
}

function SourceFeed({
  active,
  onHelp,
  openChat,
}: {
  active: View
  onHelp: () => void
  openChat: ((version: string) => void) | undefined
}) {
  const navigate = useNavigate()
  const { isMobile } = useSidebar()
  const messagesOnly = active === 'slack' || active === 'telegram'
  const github = active === 'github'
  const aws = active === 'aws'
  const notion = active === 'notion'
  const activity = github || aws || notion
  const secondary = (messagesOnly || activity || active === 'timer') && !isMobile
  const [picker, setPicker] = useState(false)
  const [scope, setScope] = useState<Receipt | null>(null)
  const [initialRoom, setInitialRoom] = useState<Receipt | null>(null)
  const [timerSelection, setTimerSelection] = useState<TimerSelection>({ view: 'all' })
  const {
    range,
    repo: requestedRepo,
    target: requestedTarget,
    root: requestedRoot,
    kind: requested,
    group: requestedGroup,
    content: requestedContent,
  } = messages.useSearch()
  const target = aws ? requestedTarget : undefined
  const repo = github ? requestedRepo : undefined
  const root = notion ? requestedRoot : undefined
  const local = active === 'manual' || active === 'timer'
  const choices = filters[active]
  const kind = choices.find((choice) => choice.value === requested)?.value ?? 'all'
  const title = viewNames[active]
  const group = messagesOnly ? (requestedGroup ?? 'day') : undefined
  const content = group === 'content' ? (requestedContent ?? 'all') : undefined
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [speed, setSpeed] = useState(() => sessionStorage.getItem('speed') ?? '5')
  const [selected, setSelected] = useState<Receipt | null>(null)
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 200)
    return () => clearTimeout(timer)
  }, [text])
  const params = {
    source: active,
    repo,
    target,
    root,
    range,
    kind,
    q: query,
    group,
    content,
    room: group === 'conversation' ? undefined : scope?.seq,
  }
  // Filter the visible timeline without changing the selected conversation.
  // On phones the standalone conversation list itself can also be searched.
  const viewingChat = group === 'conversation' && (secondary || !!scope)
  const directoryParams = { source: active, group: 'conversation', kind: 'all', q: '' } as const
  const feed = useEvents(viewingChat ? directoryParams : params, Number(speed))
  const directory = useEvents(
    directoryParams,
    Number(speed),
    messagesOnly && group !== 'conversation' && (secondary || picker),
  )
  const data = feed.data?.pages[0]
  // The repository list is independent of timeline filters. Keep the groups
  // mounted while a new query loads so they retain their scroll and open state.
  const [lastRepositories, setLastRepositories] = useState(data?.repositories)
  useEffect(() => {
    if (data?.repositories) setLastRepositories(data.repositories)
  }, [data?.repositories])
  const repositories = feed.isPending ? lastRepositories : data?.repositories
  const currentRoot = data?.notionTargets?.find((item) => item.id === root)
  const rows = feed.data?.pages.flatMap((page) => page.messages) ?? []
  const index = group === 'conversation' ? feed : directory
  const rooms = index.data?.pages.flatMap((page) => page.messages) ?? []
  const chat = viewingChat ? (scope ?? initialRoom ?? rooms[0] ?? null) : null
  // Pin the initially displayed chat when new messages reorder the sidebar.
  useEffect(() => {
    if (group !== 'conversation') setInitialRoom(null)
    else if (chat && !scope) setInitialRoom(chat)
  }, [chat, group, scope])
  const sample = data?.sample
  const [refresh, setRefresh] = useState(0)
  const inbox = usePersonalInbox(params, Number(speed), refresh)
  const retry = () => {
    setRefresh((n) => n + 1)
    void client.refetchQueries({ queryKey: ['events'], type: 'active' })
  }
  const change = (values: z.infer<typeof searchSchema>) => {
    void navigate({
      to: '/',
      search: {
        source: active,
        repo,
        target,
        root,
        group,
        content: content === 'all' ? undefined : content,
        range,
        kind: kind === 'all' ? undefined : kind,
        ...values,
      },
    })
  }
  const clear = () => {
    setText('')
    setQuery('')
    change({ kind: undefined, range: undefined, content: undefined })
  }
  // When a reminder fires or is cancelled, return to the remaining schedule.
  const focusedTimer = data?.timers.find((item) => item.id === timerSelection.id)
  const timerView = timerSelection.view
  const sidebar = messagesOnly ? (
    <ConversationSidebar
      source={active}
      rooms={rooms}
      now={index.data?.pages[0]?.now ?? 0}
      sample={index.data?.pages[0]?.sample}
      more={index.hasNextPage}
      fetching={index.isFetching}
      error={index.isError}
      loadMore={() => void index.fetchNextPage()}
      selected={chat ?? scope}
      onChoose={(room) => {
        setScope(room)
        setPicker(false)
        if (!room && group === 'conversation') change({ group: 'day' })
      }}
    />
  ) : github || aws ? (
    <ActivitySidebar
      source={active}
      choices={aws ? [...new Set(data?.awsFeeds?.map((feed) => feed.target))] : repositories}
      selected={repo ?? target}
      onChoose={(name) => {
        change(aws ? { target: name } : { repo: name })
        setPicker(false)
      }}
    />
  ) : notion ? (
    <NotionSidebar
      targets={data?.notionTargets}
      now={data?.now ?? 0}
      selected={root}
      onChoose={(id) => {
        change({ root: id })
        setPicker(false)
      }}
    />
  ) : active === 'timer' ? (
    <TimerSidebar
      timers={data?.timers}
      selected={focusedTimer ? timerSelection : { view: timerView }}
      onChoose={(selection) => {
        setTimerSelection(selection)
        setPicker(false)
      }}
    />
  ) : null
  const pickerLabel = aws
    ? (target ?? 'All accounts')
    : notion
      ? (currentRoot?.name ?? 'All Notion')
      : github
        ? (repo ?? 'All repositories')
        : active === 'timer'
          ? (focusedTimer?.text ?? timerViews[timerView].label)
          : scope
            ? roomName(scope, sample)
            : 'All ' + title
  const heading =
    active === 'timer' && timerView !== 'all'
      ? focusedTimer
        ? 'Scheduled timer'
        : timerViews[timerView].label + ' timers'
      : secondary && group !== 'conversation' && scope
        ? roomName(scope, sample)
        : isMobile
          ? title
          : (repo ?? target ?? currentRoot?.name ?? title)
  return (
    <div className={secondary ? 'source-layout' : undefined}>
      {secondary && sidebar}
      {isMobile && picker && (
        <Panel
          title={
            aws
              ? 'Accounts & regions'
              : notion
                ? 'Pages & databases'
                : github
                  ? 'Repositories'
                  : active === 'timer'
                    ? 'Timers'
                    : title + ' conversations'
          }
          onClose={() => setPicker(false)}
        >
          {sidebar}
        </Panel>
      )}
      <div className={secondary ? 'source-main' : undefined}>
        <div className={cn('workspace', messagesOnly && 'chat-workspace', messagesOnly && active)}>
          <div className="page-head">
            <PageTitle title={heading} sample={!!sample} />
            <div className="tools">
              <Choice
                label="Auto-refresh"
                quiet
                value={speed}
                choices={speeds}
                onChange={(value) => {
                  setSpeed(value)
                  sessionStorage.setItem('speed', value)
                  if (value !== '0') retry()
                }}
              >
                {speed === '0' ? (
                  <>
                    <Pause size={14} />
                    <span className="speed-label">Paused</span>
                  </>
                ) : (
                  <>
                    <span className={cn('status-dot', feed.isError && 'error')} />
                    <span className="speed-label">Auto-refresh</span>
                  </>
                )}
              </Choice>
              <Button
                size="icon"
                title="Refresh now"
                aria-label="Refresh now"
                disabled={feed.isFetching}
                onClick={retry}
              >
                <RefreshCw className={cn(feed.isFetching && 'animate-spin')} size={16} />
              </Button>
            </div>
          </div>
          {feed.isError && (
            <div role="alert" className="notice">
              <span>
                Couldn’t read the event journal.{' '}
                {data
                  ? 'Showing the last successful refresh.'
                  : 'Check the data directory and permissions.'}
              </span>
              <Button size="small" onClick={retry}>
                Try again
              </Button>
            </div>
          )}
          {sidebar && isMobile && group !== 'conversation' && (
            <Button
              className="source-picker"
              size="small"
              aria-haspopup="dialog"
              onClick={() => setPicker(true)}
            >
              <span className="truncate">{pickerLabel}</span>
              <ChevronDown size={14} />
            </Button>
          )}
          {local && (
            <LocalEvents
              source={active}
              timers={data?.timers}
              view={timerView}
              focused={focusedTimer}
              onSaved={(submitted) => {
                if (submitted && (text || query || range)) clear()
                retry()
              }}
            />
          )}
          {timerView !== 'scheduled' && (
            <section aria-label={title + ' events'}>
              <div className="feed-toolbar">
                {group && (
                  <GroupPicker
                    value={group}
                    onChange={(next) => change({ group: next, content: undefined })}
                  />
                )}
                <div className="log-controls">
                  <label className="search">
                    <Search size={17} />
                    <input
                      type="search"
                      value={text}
                      maxLength={200}
                      aria-label={messagesOnly ? 'Search messages' : 'Search events'}
                      placeholder={
                        activity
                          ? 'Search ' + title + ' activity'
                          : local
                            ? 'Search events'
                            : chat
                              ? 'Search this conversation'
                              : messagesOnly
                                ? 'Search messages, IDs or files'
                                : 'Search events, IDs or files'
                      }
                      onChange={(e) => setText(e.target.value)}
                    />
                    {text && (
                      <Button
                        variant="ghost"
                        size="small"
                        aria-label="Clear search"
                        onClick={() => setText('')}
                      >
                        <X size={15} />
                      </Button>
                    )}
                  </label>
                  {choices.length > 0 && (
                    <Choice<z.infer<typeof filter>>
                      label={
                        activity ? title + ' view' : messagesOnly ? 'Message type' : 'Event type'
                      }
                      value={kind}
                      choices={choices}
                      icon={<ListFilter size={15} />}
                      onChange={(value) => change({ kind: value === 'all' ? undefined : value })}
                    />
                  )}
                  <Choice
                    label="Time range"
                    value={range ?? 'all'}
                    icon={<CalendarDays size={16} />}
                    choices={[allTime, ...ranges]}
                    onChange={(value) => change({ range: value === 'all' ? undefined : value })}
                  />
                </div>
              </div>
              {aws && data && <AwsCoverage data={data} target={target} />}
              {notion &&
                data?.notionTargets?.some(
                  (item) => (!root || item.id === root) && item.status !== 'ok',
                ) && (
                  <p className="op-hint my-2" role="status">
                    Some Notion content couldn’t sync. Check the connection and access to the
                    selected pages and databases.
                  </p>
                )}
              {(inbox.error || inbox.partial) && (
                <p className="op-hint my-2" role="status">
                  {inbox.error
                    ? 'Telegram Personal is unavailable. Refresh to try again.'
                    : 'Showing recent Telegram chats. Open Telegram Personal for the full list.'}
                </p>
              )}
              <div className="messages-panel">
                {content && (
                  <ContentPicker
                    value={content}
                    totals={data?.totals}
                    onChange={(next) => change({ content: next === 'all' ? undefined : next })}
                  />
                )}
                {(messagesOnly || activity) && data && !data.ready && !feed.isError ? (
                  <div className="empty-list">
                    <span className="empty-icon">
                      <Database size={23} />
                    </span>
                    <strong>Waiting for the event journal.</strong>
                    <p>
                      Start the {title} listener with <code>npm start</code> in a separate terminal.
                    </p>
                    <Button size="small" onClick={onHelp}>
                      Setup instructions
                    </Button>
                  </div>
                ) : group === 'conversation' && rows.length > 0 && data ? (
                  <Conversations
                    key={chat && roomKey(chat)}
                    room={chat}
                    mobile={isMobile}
                    clear={clear}
                    onRoomChange={setScope}
                    rooms={rows}
                    params={params}
                    seconds={Number(speed)}
                    now={data.now}
                    sample={sample}
                    onSelect={setSelected}
                    more={feed.hasNextPage}
                    fetching={feed.isFetching}
                    loadMore={() => void feed.fetchNextPage()}
                  />
                ) : (
                  <MessageList
                    personal={inbox.entries}
                    openChat={openChat}
                    source={active}
                    group={group}
                    content={content}
                    rows={rows}
                    now={data?.now}
                    sample={sample}
                    onSelect={setSelected}
                    loading={feed.isPending}
                    error={!data && feed.isError}
                    filtered={
                      !!query || kind !== 'all' || !!range || (!!content && content !== 'all')
                    }
                    clear={clear}
                  />
                )}
                {group !== 'conversation' && feed.hasNextPage && (
                  <div className="load-more">
                    <Button
                      disabled={feed.isFetching}
                      onClick={() => {
                        void feed.fetchNextPage()
                      }}
                    >
                      Load more
                    </Button>
                  </div>
                )}
              </div>
            </section>
          )}
          {data && (
            <footer>
              <span>
                <Database size={13} />
                {sample ? 'Sample journal' : 'Local journal'}
                {!local && ' · Read-only'}
              </span>
              <span>
                Updated{' '}
                {new Date(data.now).toLocaleTimeString(undefined, {
                  hour: 'numeric',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </span>
            </footer>
          )}
          {selected && (
            <Detail message={selected} sample={sample} onClose={() => setSelected(null)} />
          )}
        </div>
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <DevicePairing>
        <SidebarProvider>
          <ChatProvider>
            <RouterProvider router={router} />
          </ChatProvider>
        </SidebarProvider>
      </DevicePairing>
    </QueryClientProvider>
  </StrictMode>,
)
