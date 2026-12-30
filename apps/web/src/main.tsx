import './validation.ts'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useQuery, QueryClientProvider } from '@tanstack/react-query'
import {
  ChevronDown,
  ChevronLeft,
  Inbox as InboxIcon,
  Menu,
  PanelLeftOpen,
  SquarePen,
  WifiOff,
} from 'lucide-react'
import { RunRejected } from '@piteser/ag-ui'
import { domainForPath, domainPath, isDomain } from '@piteser/core/operations'
import {
  id as chatId,
  botLabel,
  model,
  promptLimit,
  projectKey,
  projectMembers,
  projectNames,
  type ProjectKey,
  type InboxFocus,
  type Command,
  type Model,
  type Workspace,
} from '@piteser/core'
import { z } from 'zod'
import { Button, cn, Panel } from '@piteser/ui'
import { boardPath, useNavigation } from './navigation.ts'
import { Dashboard, type Connection } from './dashboard.tsx'
import { RailSlot } from '@piteser/dashboard'
import { api, queries, refresh, clearWorkspace, setPaired } from './api.ts'
import { useMedia, useTheme, useViewport } from './device.ts'
import { Pair, Loading, Notifications, type Appearance } from './welcome.tsx'
import { BotAvatar, botDraft, coordinator, projectAccess } from './bots.tsx'
import { ToolPanel, type Tool } from './tools.tsx'
import {
  Sidebar,
  SectionLinks,
  RoomMenu,
  EditRoom,
  sections,
  type Edit,
  type Section,
} from './sidebar.tsx'
import { Home } from './home.tsx'
import { Inbox } from './activity.tsx'
import { useBrief } from './briefing.tsx'
import {
  SinceYouLeft,
  unreadResults,
  type BoardTarget,
  type UnreadResult,
  type TurnTarget,
} from './continuity.tsx'
import { Questions, Workflows } from './workflows.tsx'
import { resolveReview, WorkReview, type WorkPanel } from './work-review.tsx'
import { FollowUpCard } from './follow-up.tsx'
import { discussionProject, projectWork } from './project-filter.tsx'
import { MemoryConflicts } from './memory-conflicts.tsx'
import { WorkspaceTools } from './workspace-tools.tsx'
import { OpenBoard } from './handoff.tsx'
import { useFiles } from './attachments.tsx'
import { discardUploads } from './file-transfer.ts'
import { Composer, Conversation, Suggestions, type Streaming } from './chat.tsx'
import { UpdateProvider, UpdateBanner, UpdateSettings, useDrafts } from './updates.tsx'
import './styles.css'
import './workspace.css'

const Projects = lazy(() =>
  import('./projects.tsx').then(({ Projects }) => ({ default: Projects })),
)
const Schedules = lazy(() =>
  import('./schedules.tsx').then(({ Schedules }) => ({ default: Schedules })),
)
const Timeline = lazy(() =>
  import('./timeline.tsx').then(({ Timeline }) => ({ default: Timeline })),
)
const Board = lazy(() => import('./board.tsx').then(({ Board }) => ({ default: Board })))

function App() {
  const appearance = useTheme()
  useViewport()
  const session = useQuery({ queryKey: ['session'], queryFn: api.session })
  const [onboarding, setOnboarding] = useState(false)
  useEffect(() => {
    if (session.data?.paired === false) clearWorkspace()
  }, [session.data?.paired])
  if (!session.data)
    return <Loading {...(session.isError ? { retry: () => void session.refetch() } : {})} />
  if (!session.data.paired)
    return <Pair onPaired={() => setOnboarding(!domainForPath(location.pathname))} />
  if (onboarding) return <Notifications done={() => setOnboarding(false)} />
  return <Connected appearance={appearance} />
}

function Connected({ appearance }: { appearance: Appearance }) {
  const [incompatible, setIncompatible] = useState(false)
  const workspace = useQuery({
    queryKey: ['workspace'],
    queryFn: async () => {
      const next = await api.workspace()
      // A rolled-back server cannot honor the recipient. Keep the previous
      // workspace mounted so a retry doesn't destroy unsent drafts.
      if (
        !Array.isArray(next.bots) ||
        !next.bots.some((b) => b.id === coordinator && b.coordinator)
      ) {
        setIncompatible(true)
        throw new Error('Incompatible workspace')
      }
      setIncompatible(false)
      return next
    },
  })
  const [stream, setStream] = useState<Connection>(navigator.onLine ? 'connecting' : 'offline')
  useEffect(() => {
    const events = new EventSource('/api/events')
    // One feed serves chat, the Inbox and the currently visible dashboard.
    let timer: number | undefined
    function invalidateDashboard() {
      if (timer !== undefined || document.hidden) return
      timer = window.setTimeout(() => {
        timer = undefined
        void queries.invalidateQueries({ queryKey: ['operations'] })
      }, 250)
    }
    const unpair = () => setPaired(false)
    window.addEventListener('piteser-session-ended', unpair)
    let reconnecting = false
    events.onopen = () => {
      setStream('live')
      // Channel availability belongs to this server process, not the stored revision.
      if (reconnecting) void queries.invalidateQueries({ queryKey: ['workspace'] })
      reconnecting = false
    }
    events.onerror = () => {
      reconnecting = true
      setStream('offline')
      void queries.invalidateQueries({ queryKey: ['session'] })
    }
    for (const name of ['revision', 'models', 'schedule'])
      events.addEventListener(name, invalidateDashboard)
    events.addEventListener('revision', (event) => {
      if (queries.getQueryData<Workspace>(['workspace'])?.revision !== Number(event.data))
        void refresh()
    })
    events.addEventListener('models', () => void refresh())
    events.addEventListener('schedule', () => void refresh())
    const foreground = () => {
      if (!document.hidden) void queries.invalidateQueries()
    }
    document.addEventListener('visibilitychange', foreground)
    return () => {
      events.close()
      window.clearTimeout(timer)
      window.removeEventListener('piteser-session-ended', unpair)
      document.removeEventListener('visibilitychange', foreground)
    }
  }, [])
  if (!workspace.data && !incompatible)
    return <Loading {...(workspace.isError ? { retry: () => void workspace.refetch() } : {})} />
  const retry = () => void workspace.refetch()
  return (
    <>
      {workspace.data && (
        <Desk
          appearance={appearance}
          state={workspace.data}
          stream={stream}
          paused={incompatible}
        />
      )}
      {incompatible && (
        <Panel title="Update Piteser" drawer close={retry}>
          <div className="space-y-5 p-5">
            <h2 className="text-xl font-semibold">Update Piteser</h2>
            <p role="alert" className="text-sm leading-relaxed text-muted-foreground">
              This server can’t confirm which bot should receive your message. Sending is paused.
              Check for an app update or retry when the server is ready.
            </p>
            <UpdateSettings />
            <Button
              variant="outline"
              disabled={workspace.isFetching}
              className="h-11 w-full"
              onClick={retry}
            >
              Retry connection
            </Button>
          </div>
        </Panel>
      )}
    </>
  )
}

const draftId = z
  .string()
  .startsWith('@')
  .refine((value) => chatId.safeParse(value.slice(1)).success)
const roomModels = z.array(z.tuple([z.union([chatId, draftId]), model]))
function pendingRoomModels() {
  try {
    const data = roomModels.safeParse(JSON.parse(sessionStorage.getItem('room-models') ?? '[]'))
    if (data.success) return new Map(data.data)
  } catch {
    // Ignore malformed or inaccessible session data.
  }
  return new Map<string, Model>()
}

function loadModel() {
  try {
    return model.safeParse(JSON.parse(localStorage.getItem('model') ?? 'null')).data
  } catch {
    return
  }
}

// Only Piteser remembers the last device choice. Each specialist starts on
// its own configured route, with per-draft and per-room overrides.
function useRoomModel(
  state: Workspace,
  active: string,
  botId: string,
  saved: Model | undefined,
  live: Model | undefined,
  empty: boolean,
  project: ProjectKey | undefined,
) {
  const [preferred, prefer] = useState<Model | undefined>(loadModel)
  const [pending, update] = useState(pendingRoomModels)
  const bot = state.bots.find((b) => b.id === botId)
  const key = empty ? botDraft(botId, project) : active
  const requested =
    pending.get(key) ?? (empty ? (bot?.coordinator ? (preferred ?? bot) : bot) : (live ?? saved))
  const provider = state.providers.find(
    (p) =>
      bot &&
      requested &&
      p.available &&
      p.id === requested.provider &&
      p.models.includes(requested.model),
  )
  const selection =
    provider && requested ? { provider: provider.id, model: requested.model } : undefined
  const unavailable =
    requested && !provider ? requested.provider + ' · ' + requested.model : undefined

  function choose(next: Model) {
    if (key) update((previous) => new Map(previous).set(key, next))
    if (bot?.coordinator && !project) {
      prefer(next)
      localStorage.setItem('model', JSON.stringify(next))
    }
  }
  function clearChoice(id: string, scope?: ProjectKey) {
    if (id === coordinator && !scope) {
      prefer(undefined)
      localStorage.removeItem('model')
    } else
      update((previous) => {
        const next = new Map(previous)
        next.delete(botDraft(id, scope))
        return next
      })
  }
  useEffect(() => {
    // Drop an override when a saved turn reflects it or its room is gone.
    const ids = new Set(state.threads.map((room) => room.id))
    for (const b of state.bots) {
      ids.add(botDraft(b.id))
      for (const scope of projectKey.options) ids.add(botDraft(b.id, scope))
    }
    const keep = new Map(pending)
    for (const [id, choice] of pending) {
      if (
        !ids.has(id) ||
        (id === active && choice.provider === saved?.provider && choice.model === saved.model)
      )
        keep.delete(id)
    }
    if (keep.size !== pending.size) update(keep)
    if (keep.size) sessionStorage.setItem('room-models', JSON.stringify([...keep]))
    else sessionStorage.removeItem('room-models')
  }, [active, saved?.provider, saved?.model, pending, state.threads, state.bots])
  function restoreChoice(next: Model) {
    // New Piteser drafts read the device preference directly. An override
    // for the empty key would shadow later choices after a rejected run.
    if (!key) return
    update((previous) => (previous.has(key) ? previous : new Map(previous).set(key, next)))
  }
  return { bot, provider, selection, unavailable, choose, clearChoice, restoreChoice }
}

type View = Section | 'chat'
type PrivateView = 'brief' | 'chat'

function restore(state: Workspace) {
  const saved = sessionStorage.getItem('view')
  const threadId = sessionStorage.getItem('thread')
  const old = state.threads.find((item) => item.id === threadId)
  const channel = old && old.source !== 'web'
  // The inbox can replace or sit beside the private chat. Remember what
  // to return to even if a device applies an update on the other surface.
  const previous = sessionStorage.getItem('private-view')
  const privateView: PrivateView =
    saved === 'chat' && !channel
      ? 'chat'
      : saved === 'brief' || saved === 'rooms'
        ? 'brief'
        : previous === 'chat' || (!previous && old?.source === 'web')
          ? 'chat'
          : 'brief'
  const view: View =
    saved === 'chat' && channel
      ? 'activity'
      : (sections.find((section) => section === saved) ?? privateView)
  return {
    view,
    privateView,
    drawer:
      saved === 'chats' || (view !== 'activity' && sessionStorage.getItem('sidebar-open') === '1'),
    chat: old?.source === 'web' ? old.id : '',
    activity: channel ? old.id : (sessionStorage.getItem('activity-thread') ?? ''),
  }
}

function Desk({
  appearance,
  state,
  stream,
  paused,
}: {
  appearance: Appearance
  state: Workspace
  stream: Connection
  paused: boolean
}) {
  const compact = useMedia('(max-width: 759px)')
  const [collapsed, collapse] = useState(false)
  const [initial] = useState(() => restore(state))
  const [slot, setSlot] = useState<HTMLDivElement | null>(null)
  const wide = useMedia('(min-width: 1200px)')
  const [drawer, showDrawer] = useState(initial.drawer)
  const [inboxKey, resetInbox] = useState(0)
  const { following, actionable } = useBrief(state)
  const unread = unreadResults(state)
  const [focus, setFocus] = useState<InboxFocus>()
  const [reviewPanel, setReviewPanel] = useState<WorkPanel>()
  const [inboxProject, filterInbox] = useState<ProjectKey>()
  const [taskId, selectTask] = useState<string>()
  const [jump, setJump] = useState<TurnTarget>()
  const [boardResult, setBoardResult] = useState<BoardTarget>()
  const [choosingResult, chooseResult] = useState<UnreadResult['kind']>()
  const [workspaceProject, showProject] = useState(
    () => projectKey.safeParse(sessionStorage.getItem('workspace-project')).data,
  )
  const [workflowId, showWorkflow] = useState<string>()
  const [newProject, setNewProject] = useState(
    () => projectKey.safeParse(sessionStorage.getItem('chat-project')).data,
  )
  const [channelId, showChannel] = useState(initial.activity)
  const channel = state.threads.find((item) => item.id === channelId && item.source !== 'web')
  const [discussion, confirmDiscussion] = useState('')
  const [tool, open] = useState<Tool | null>(null)
  const [edit, setEdit] = useState<Edit | null>(null)
  const [notice, notify] = useState('')
  const [selected, setActive] = useState(initial.chat)
  const closePanels = useCallback(() => {
    setJump(undefined)
    setBoardResult(undefined)
    setReviewPanel(undefined)
    chooseResult(undefined)
    showDrawer(false)
    open(null)
  }, [])
  const { page, view, privateView, navigate, changeWorkView } = useNavigation(initial, closePanels)
  const onBoard = page.domain === 'work' && page.workView === 'board'
  const inbox = view === 'activity'
  const split = inbox && !compact
  const briefing = privateView === 'brief'
  const sidebar = compact ? drawer : !collapsed && !inbox
  const showMain = !compact || (!drawer && !inbox)
  const chat = showMain && (view === privateView || split)
  const inboxState = inbox && inboxProject ? projectWork(state, inboxProject) : state
  const hasExtras = !!(
    inboxState.questions?.length ||
    inboxState.memoryConflicts?.length ||
    unreadResults(inboxState).length
  )
  useEffect(() => {
    // Migrate sessions that used the same slot for web and channel threads.
    if (!initial.chat && initial.activity) {
      sessionStorage.removeItem('thread')
      sessionStorage.setItem('activity-thread', initial.activity)
    }
    sessionStorage.setItem('view', initial.view)
    sessionStorage.setItem('private-view', initial.privateView)
  }, [initial])
  const active = briefing ? '' : selected
  const [newBot, setNewBot] = useState(
    () => chatId.safeParse(sessionStorage.getItem('chat-bot')).data ?? coordinator,
  )
  const [drafts, setDrafts, versions, setVersions] = useDrafts()
  // A late rejection must not replace a newer draft or follow the owner
  // into another room. Drop the ticket on the first edit to that draft.
  const recoverable = useRef(new Map<string, string>())
  const earlyEdits = useRef(new Set<string>())
  const [runs, setRuns] = useState<Record<string, Streaming>>({})
  const connection = useRef(new AbortController())
  const pending = state.approvals.filter((item) => item.status === 'pending').length
  const summary = state.threads.find((t) => t.id === active && t.source === 'web')
  const live = runs[active]
  const thread = useQuery({
    queryKey: ['thread', active],
    queryFn: ({ signal }) => api.thread(active, signal),
    enabled: Boolean(summary),
  })
  const last = summary ? thread.data?.turns.at(-1) : undefined
  const runId = live?.runId ?? (last?.status === 'running' ? last.id : undefined)
  const empty = !summary && !live
  const botId = briefing
    ? coordinator
    : empty
      ? newBot
      : (summary?.botId ?? live?.botId ?? coordinator)
  const project = briefing
    ? undefined
    : (summary?.project ?? live?.project ?? (empty ? newProject : undefined))
  const profile = state.projects?.find((item) => item.id === project)
  const projectVersion = profile?.version ?? 'initial'
  const members = project ? projectMembers(project, state.bots, state.projects) : state.bots
  const permitted = !project || (!!state.projects && members.some((member) => member.id === botId))
  const draft = summary || live ? active : botDraft(botId, project)
  const { bot, provider, selection, unavailable, choose, clearChoice, restoreChoice } =
    useRoomModel(state, active, botId, last, live, empty, project)
  const name = bot ? botLabel(bot) : (summary?.botName ?? live?.botName ?? 'Removed bot')
  function touchDraft() {
    recoverable.current.delete(draft)
    if (project && (!versions[draft] || (!drafts[draft] && !files.files.length)))
      setVersions((previous) => ({ ...previous, [draft]: projectVersion }))
    // The first response may arrive after the owner has started another
    // message, before this room appears in the server snapshot.
    if (live && !summary) earlyEdits.current.add(active)
  }
  const files = useFiles(
    draft,
    selection ? (provider?.attachmentTypes?.[selection.model] ?? []) : [],
    undefined,
    [chat, paused, botId, selection?.provider, selection?.model].join(':'),
    touchDraft,
  )
  const previews = { ...drafts }
  const contextChanged = !!(
    project &&
    (drafts[draft] || files.files.length) &&
    versions[draft] &&
    versions[draft] !== projectVersion
  )
  const { retain } = files
  useEffect(() => {
    retain(
      new Set([
        ...state.threads.map((room) => room.id),
        ...Object.keys(runs),
        ...state.bots.flatMap(({ id }) => [
          botDraft(id),
          ...projectKey.options.map((scope) => botDraft(id, scope)),
        ]),
      ]),
    )
  }, [state.bots, state.threads, retain, runs])
  for (const [id, items] of Object.entries(files.drafts)) {
    if (items.length && !previews[id]?.trim())
      previews[id] = items.map((item) => item.name).join(', ')
  }
  const setWorkspaceProject = useCallback((scope?: ProjectKey) => {
    showProject(scope)
    if (scope) sessionStorage.setItem('workspace-project', scope)
    else sessionStorage.removeItem('workspace-project')
  }, [])
  const openBoard = useCallback(
    (id: string, entryId?: string, replace = false) => {
      const post = queries
        .getQueryData<Workspace>(['workspace'])
        ?.discussions.find((item) => item.id === id)
      setWorkspaceProject(post ? discussionProject(post) : undefined)
      sessionStorage.setItem('discussion', id)
      navigate('board', replace)
      if (entryId) setBoardResult({ id, entryId })
    },
    [navigate, setWorkspaceProject],
  )
  const activity = useCallback(
    (id: string, target?: InboxFocus, scope?: ProjectKey) => {
      filterInbox(scope)
      if (target || scope) {
        sessionStorage.removeItem('inbox-history')
        resetInbox((value) => value + 1)
      }
      setFocus(target)
      showChannel(id)
      if (id) sessionStorage.setItem('activity-thread', id)
      else sessionStorage.removeItem('activity-thread')
      navigate('activity')
    },
    [navigate],
  )
  const chatScope = useCallback((scope?: ProjectKey) => {
    setNewProject(scope)
    if (scope) sessionStorage.setItem('chat-project', scope)
    else sessionStorage.removeItem('chat-project')
  }, [])
  const select = useCallback(
    (id: string) => {
      const item = queries.getQueryData<Workspace>(['workspace'])?.threads.find((t) => t.id === id)
      if (item && item.source !== 'web') {
        activity(id)
        return
      }
      // If another device removes this chat, keep its recipient instead
      // of opening an unrelated specialist's draft.
      if (item) {
        chatScope(item.project)
        const recipient = item.botId ?? coordinator
        setNewBot(recipient)
        sessionStorage.setItem('chat-bot', recipient)
      }
      setActive(id)
      sessionStorage.setItem('thread', id)
      navigate('chat')
    },
    [navigate, activity, chatScope],
  )
  const openResult = useCallback(
    (result: UnreadResult) => {
      if (result.kind === 'discussion') {
        openBoard(result.id, result.entryId)
      } else {
        select(result.id)
        setJump({ threadId: result.id, turnId: result.entryId, side: 'reply' })
      }
    },
    [openBoard, select],
  )
  function jumpToTurn(target: TurnTarget, quote?: string) {
    const room = state.threads.find((item) => item.id === target.threadId && item.source === 'web')
    if (!room) return notify('This chat is no longer available.')
    select(target.threadId)
    setJump({ ...target })
    if (quote) {
      const text = [drafts[target.threadId], quote].filter(Boolean).join('\n\n')
      if (text.length > promptLimit) return notify('Shorten your draft before adding this quote.')
      recoverable.current.delete(target.threadId)
      if (room.project && !versions[room.id]) {
        const version = state.projects?.find((p) => p.id === room.project)?.version ?? 'initial'
        setVersions((previous) => ({ ...previous, [room.id]: version }))
      }
      setDrafts((previous) => ({ ...previous, [target.threadId]: text }))
    }
  }
  function begin(id: string, scope?: ProjectKey) {
    chatScope(scope)
    setNewBot(id)
    sessionStorage.setItem('chat-bot', id)
    select('')
  }
  function startDiscussion(text: string) {
    const key = botDraft(coordinator)
    recoverable.current.delete(key)
    setDrafts((previous) => {
      const next = { ...previous, [key]: text }
      if (view === 'activity' && channel && previous[channel.id]) delete next[channel.id]
      return next
    })
    confirmDiscussion('')
    begin(coordinator)
  }
  function discuss(text: string) {
    // Discuss stages a private prompt. Never send automatically or silently
    // merge it with the owner's existing draft or staged attachments.
    if (previews[botDraft(coordinator)]?.trim()) confirmDiscussion(text)
    else startDiscussion(text)
  }
  const combined = [drafts[botDraft(coordinator)], discussion].filter(Boolean).join('\n\n')
  function section(next: Section | 'board', scope?: ProjectKey, workflow?: string) {
    setWorkspaceProject(scope)
    showWorkflow(workflow)
    if (next === 'board' && scope) sessionStorage.removeItem('discussion')
    if (next === 'activity') activity('', undefined, scope)
    else navigate(next)
  }
  function openSidebar() {
    if (inbox) navigate(privateView)
    if (compact) showDrawer(true)
    else collapse(false)
  }
  function closeSidebar() {
    showDrawer(false)
    if (!compact) collapse(true)
  }
  // If the phone drawer grows into a permanent sidebar, returning to the
  // cover should keep the selected conversation in front.
  useEffect(() => {
    if (!compact) showDrawer(false)
    if (compact && drawer) sessionStorage.setItem('sidebar-open', '1')
    else sessionStorage.removeItem('sidebar-open')
  }, [compact, drawer])
  useEffect(() => {
    const controller = connection.current
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (!notice) return
    const timeout = setTimeout(() => notify(''), 5000)
    return () => clearTimeout(timeout)
  }, [notice])
  useEffect(() => {
    let cancelled = false
    const activate = async (target: string) => {
      if (target === 'approvals') {
        if (document.querySelector('[role="dialog"]')) notify('A request needs your review.')
        else open('approvals')
      }
      if (target === 'brief' || target === 'inbox') {
        await refresh()
        if (document.querySelector('[role="dialog"], [data-editing]'))
          notify(target === 'brief' ? 'A Slack request needs review.' : 'Your Inbox has an update.')
        else {
          sessionStorage.removeItem('inbox-history')
          resetInbox((value) => value + 1)
          activity('')
        }
      }
      if (target === 'board' || target === 'latest') {
        await refresh()
        const latest = queries.getQueryData<Workspace>(['workspace'])
        const status = queries.getQueryState(['workspace'])
        // Match the notice to durable unread results on this paired host.
        // Opening a push must never throw away an in-progress review or editor.
        if (
          !latest ||
          status?.error ||
          document.querySelector('[role="dialog"], [data-editing], [data-has-draft]:focus-within')
        ) {
          notify(target === 'board' ? 'A Board discussion is ready.' : 'A new reply is ready.')
          return
        }
        const kind = target === 'board' ? 'discussion' : 'thread'
        const matches = unreadResults(latest).filter((item) => item.kind === kind)
        if (matches.length === 1) openResult(matches[0]!)
        else if (matches.length || target === 'latest') chooseResult(kind)
        else {
          setWorkspaceProject()
          sessionStorage.removeItem('discussion')
          navigate('board')
        }
      }
    }
    if (!page.domain && location.hash) {
      const target = location.hash.slice(1)
      history.replaceState(null, '', location.pathname)
      if (target.startsWith('review/')) {
        void resolveReview(target)
          .catch(() => undefined)
          .then((destination) => {
            if (cancelled) return
            if (!destination)
              return notify(
                'This review changed or is unavailable. Open Work for the latest status.',
              )
            if (
              document.querySelector(
                '[role="dialog"], [data-editing], [data-has-draft]:focus-within',
              )
            )
              return notify('Finish your current edit before opening a review.')
            if (destination.kind === 'board') openBoard(destination.id, undefined, true)
            else if (destination.kind === 'inbox') activity('', destination.focus)
            else {
              activity('')
              setReviewPanel(destination)
            }
          })
      } else void activate(target)
    }
    const listener = (event: MessageEvent) => void activate(event.data?.open)
    navigator.serviceWorker?.addEventListener('message', listener)
    return () => {
      cancelled = true
      navigator.serviceWorker?.removeEventListener('message', listener)
    }
  }, [navigate, openResult, activity, setWorkspaceProject, openBoard, page])
  async function dispatch(command: Command) {
    if (paused) return false
    try {
      await api.dispatch(command)
      if (command.type === 'bot.update') clearChoice(command.id)
      await refresh()
      return true
    } catch (error) {
      notify((error as Error).message)
      void refresh()
      return false
    }
  }
  async function send(prompt: string) {
    if (
      !bot ||
      !selection ||
      runId ||
      paused ||
      !permitted ||
      contextChanged ||
      files.busy ||
      files.unsupported
    )
      return
    const attachments = files.files.length ? await files.upload() : []
    if (!attachments) return
    const threadId = empty ? crypto.randomUUID() : active
    const request = {
      threadId,
      runId: crypto.randomUUID(),
      prompt,
      botId,
      ...selection,
      ...(project ? { project, projectVersion } : {}),
      ...(attachments.length ? { attachmentIds: attachments.map((item) => item.id) } : {}),
    }
    const current = {
      ...request,
      botName: name,
      reply: '',
      createdAt: Date.now(),
      ...(attachments.length ? { attachments } : {}),
    }
    recoverable.current.set(draft, request.runId)
    if (briefing) {
      chatScope()
      setNewBot(coordinator)
      sessionStorage.setItem('chat-bot', coordinator)
    }
    files.forget()
    if (project)
      setVersions((previous) => {
        const next = { ...previous }
        delete next[draft]
        return next
      })
    setDrafts((previous) => ({ ...previous, [draft]: '' }))
    if (empty && (!bot.coordinator || project)) clearChoice(bot.id, project)
    select(threadId)
    setRuns((values) => ({ ...values, [threadId]: current }))
    try {
      await api.run(
        request,
        (delta) =>
          setRuns((values) => {
            const item = values[threadId]
            return item ? { ...values, [threadId]: { ...item, reply: item.reply + delta } } : values
          }),
        connection.current.signal,
      )
    } catch (error) {
      if (attachments.length) void discardUploads(attachments)
      if (
        error instanceof RunRejected &&
        !connection.current.signal.aborted &&
        recoverable.current.get(draft) === request.runId
      ) {
        const latest = queries.getQueryData<Workspace>(['workspace'])
        if (earlyEdits.current.has(threadId)) {
          // A rejected first message has no server room. Keep only the newer
          // draft and its own files, in the original recipient's draft slot.
          files.move(threadId, draft)
          if (project)
            setVersions((previous) => {
              const next = { ...previous, [draft]: previous[threadId] ?? projectVersion }
              delete next[threadId]
              return next
            })
          setDrafts((previous) => {
            const next = { ...previous, [draft]: previous[threadId] ?? '' }
            delete next[threadId]
            return next
          })
          restoreChoice(selection)
        } else if (
          latest?.bots.some((item) => item.id === botId) &&
          (empty || latest.threads.some((item) => item.id === draft))
        ) {
          if (attachments.length) files.restore()
          if (project) setVersions((previous) => ({ ...previous, [draft]: projectVersion }))
          setDrafts((previous) => ({ ...previous, [draft]: drafts[draft] ?? '' }))
          restoreChoice(selection)
        }
      }
      if (!connection.current.signal.aborted) notify((error as Error).message)
    } finally {
      earlyEdits.current.delete(threadId)
      if (recoverable.current.get(draft) === request.runId) recoverable.current.delete(draft)
      if (!connection.current.signal.aborted) {
        await refresh()
        setRuns((values) => {
          const next = { ...values }
          delete next[threadId]
          return next
        })
      }
    }
  }
  function removed(id: string) {
    recoverable.current.delete(id)
    files.forget(id)
    setVersions((previous) => {
      const next = { ...previous }
      delete next[id]
      return next
    })
    setDrafts((previous) => {
      const next = { ...previous }
      delete next[id]
      return next
    })
    if (id === channelId) activity('')
    if (selected === id) {
      setNewBot(coordinator)
      chatScope()
      sessionStorage.removeItem('chat-bot')
      setActive('')
      sessionStorage.removeItem('thread')
      if (compact && chat) showDrawer(true)
    }
  }
  const sidebarToggle = !sidebar && (
    <Button
      variant="ghost"
      size="icon"
      className="size-[44px]"
      aria-label="Open sidebar"
      onClick={openSidebar}
    >
      {compact ? <Menu className="size-[21px]" /> : <PanelLeftOpen className="size-[19px]" />}
    </Button>
  )
  const composer = bot ? (
    <Composer
      blocked={contextChanged}
      followUp={summary ? { threadId: active, runId, state, dispatch } : undefined}
      key={draft}
      files={files}
      brief={briefing}
      name={name}
      prompt={drafts[draft] ?? ''}
      setPrompt={(text) => {
        touchDraft()
        setDrafts((previous) => ({ ...previous, [draft]: text }))
      }}
      provider={provider}
      unavailable={unavailable}
      selection={paused || !permitted ? undefined : selection}
      running={!!runId}
      compact={compact}
      open={open}
      send={(prompt) => void send(prompt)}
      stop={() => {
        if (runId) void dispatch({ type: 'run.cancel', id: runId })
      }}
    />
  ) : (
    <div className="rounded-2xl bg-secondary p-4 text-sm">
      <FollowUpCard threadId={active} state={state} dispatch={dispatch} />
      <p role="status">This bot was removed. You can still read this chat.</p>
      {drafts[draft] && <p className="mt-2 whitespace-pre-wrap">{drafts[draft]}</p>}
      {files.files.length > 0 && (
        <Button variant="outline" onClick={() => files.forget()}>
          Remove selected files
        </Button>
      )}
      <Button className="mt-3 h-11" onClick={() => open('recipients')}>
        Chat with another bot
      </Button>
    </div>
  )
  const notices = (
    <>
      {!tool && !edit && <UpdateBanner />}
      {stream === 'offline' && (
        <div
          role="status"
          className="flex items-center justify-center gap-2 bg-secondary px-4 py-2 text-center text-sm"
        >
          <WifiOff className="size-4" />
          Reconnecting…
        </div>
      )}
    </>
  )
  return (
    <OpenBoard value={openBoard}>
      {sidebar && (
        <Sidebar
          state={state}
          active={chat ? active : ''}
          jumpToTurn={jumpToTurn}
          select={select}
          begin={begin}
          edit={setEdit}
          dispatch={dispatch}
          open={open}
          close={closeSidebar}
          compact={compact}
          drafts={previews}
          section={view}
          domain={page.domain}
          insights={
            page.domain === 'work' && !onBoard && wide ? (
              <div className="work-insights" ref={setSlot} />
            ) : null
          }
          navigate={section}
          notices={compact && notices}
        />
      )}
      {(showMain || page.domain) && (
        <main
          hidden={!showMain}
          className={cn(
            'flex h-full min-h-0 min-w-0 flex-1 flex-col',
            chat && 'desk',
            briefing && chat && 'home',
            page.domain === 'work' && 'work-page',
            onBoard && 'board-page',
            page.domain && 'dashboard',
          )}
        >
          {chat ? (
            <header className="reading-column chat-header flex min-h-[56px] shrink-0 items-center gap-1">
              {sidebarToggle}
              {empty ? (
                <h1 className="min-w-0 flex-1">
                  <Button
                    className="h-[44px] max-w-full gap-[6px] px-[4px] text-[17px] font-semibold tracking-tight has-[>svg]:px-[4px]"
                    variant="ghost"
                    aria-label="Choose a bot"
                    aria-description={name}
                    onClick={() => open('recipients')}
                  >
                    <BotAvatar id={botId} name={name} className="size-[26px] shrink-0" />
                    <span className="truncate">{name}</span>
                    <ChevronDown className="size-[15px] text-muted-foreground" />
                  </Button>
                </h1>
              ) : (
                <h1 className="flex min-w-0 flex-1 items-center gap-2 tracking-tight">
                  <BotAvatar id={botId} name={name} className="size-[28px] shrink-0" />
                  <span className="min-w-0">
                    <span className="block truncate text-[16px] font-semibold">
                      {summary?.title ?? live?.prompt}
                    </span>
                    <span className="block truncate text-[12px] font-normal tracking-normal text-muted-foreground">
                      {name}
                    </span>
                  </span>
                </h1>
              )}
              {project && (
                <button className="project-badge" onClick={() => section('projects', project)}>
                  {projectNames[project]}
                </button>
              )}
              <Button
                aria-label="Inbox"
                aria-description={
                  actionable === 1 ? 'One decision needs you' : actionable + ' decisions need you'
                }
                aria-expanded={inbox}
                className="inbox-trigger h-[44px] min-w-[44px] gap-[6px] rounded-full px-[8px] text-[14px] has-[>svg]:px-[8px]"
                variant={inbox ? 'secondary' : 'ghost'}
                onClick={() => (inbox ? navigate(privateView) : activity(''))}
              >
                <InboxIcon className="size-[18px]" />
                <span className="inbox-label">Inbox</span>
                {actionable > 0 && (
                  <span className="inline-flex h-[19px] min-w-[19px] items-center justify-center rounded-full bg-primary px-[4px] text-[11px] font-semibold text-primary-foreground tabular-nums">
                    {actionable > 99 ? '99+' : actionable}
                  </span>
                )}
              </Button>
              {!sidebar && summary && (
                <RoomMenu room={summary} edit={setEdit} dispatch={dispatch} />
              )}
              {(briefing ? !sidebar : !empty || !compact) && (
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={briefing ? 'New chat' : 'Start a new chat'}
                  onClick={() => begin(bot?.id ?? coordinator, project)}
                >
                  <SquarePen className="size-[20px]" />
                </Button>
              )}
            </header>
          ) : (
            <header className="workspace-bar flex min-h-[54px] shrink-0 items-center gap-1">
              {sidebarToggle}
              <Button
                variant="ghost"
                className="h-[44px] gap-1 rounded-full text-[14px]"
                onClick={() => navigate(privateView)}
              >
                <ChevronLeft className="size-[18px]" />
                Back to chat
              </Button>
              {workspaceProject &&
                (onBoard || ['workflows', 'schedules', 'projects'].includes(view)) && (
                  <Button
                    variant="ghost"
                    className="h-11 min-w-0 truncate text-[var(--brand)]"
                    onClick={() =>
                      view === 'projects'
                        ? section('projects')
                        : section('projects', workspaceProject)
                    }
                  >
                    <ChevronLeft />
                    {view === 'projects' ? 'All projects' : projectNames[workspaceProject]}
                  </Button>
                )}
              <SectionLinks
                section={view}
                domain={page.domain}
                navigate={(next) =>
                  section(
                    next,
                    !page.domain && (next === 'workflows' || next === 'schedules')
                      ? workspaceProject
                      : undefined,
                  )
                }
              />
              <Button
                aria-label="Inbox"
                variant="ghost"
                className="ml-auto h-11"
                onClick={() => activity('')}
              >
                <InboxIcon />
                {actionable > 0 && <span>{actionable}</span>}
              </Button>
            </header>
          )}
          {notices}
          {chat && project && !permitted && (
            <p role="alert" className="reading-column rounded-xl border p-3 text-sm">
              This agent is no longer available for {projectNames[project]}. Choose another member
              in the project.
            </p>
          )}
          {chat && project && permitted && contextChanged && (
            <div
              role="alert"
              className="reading-column mx-auto max-h-[30dvh] shrink-0 overflow-y-auto rounded-xl border p-3 text-sm"
            >
              <p className="font-semibold">
                {projectNames[project]} settings changed while you were writing.
              </p>
              <p className="my-2 whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                {profile?.brief || 'The current project brief is empty.'}
              </p>
              <Button
                variant="outline"
                className="min-h-11"
                onClick={() =>
                  setVersions((previous) => ({ ...previous, [draft]: projectVersion }))
                }
              >
                Use current settings
              </Button>
            </div>
          )}
          <Suspense
            fallback={
              <p role="status" className="m-auto text-sm text-muted-foreground">
                Opening workspace…
              </p>
            }
          >
            {page.domain ? (
              <RailSlot value={slot}>
                <Dashboard
                  key={page.key}
                  visit={page.key}
                  domain={page.domain}
                  connection={stream}
                  manage={() => open('bots')}
                  work={{
                    view: page.workView,
                    changeView: changeWorkView,
                    board: (
                      <Board
                        project={workspaceProject}
                        changeProject={setWorkspaceProject}
                        jump={boardResult}
                        state={state}
                        dispatch={dispatch}
                      />
                    ),
                  }}
                />
              </RailSlot>
            ) : view === 'projects' ? (
              <Projects
                key={workspaceProject}
                state={state}
                dispatch={dispatch}
                project={workspaceProject}
                navigate={section}
                select={select}
                openBoard={openBoard}
                begin={begin}
                review={(scope, target) => activity('', target, scope)}
                openTask={(id) => {
                  selectTask(id)
                  open('tasks')
                }}
              />
            ) : view === 'timeline' ? (
              <Timeline
                state={state}
                dispatch={dispatch}
                openBoard={openBoard}
                openThread={(id, turnId) => {
                  if (
                    turnId &&
                    state.threads.some((room) => room.source === 'web' && room.id === id)
                  )
                    jumpToTurn({ threadId: id, turnId })
                  else select(id)
                }}
              />
            ) : view === 'schedules' ? (
              <Schedules
                key={workspaceProject}
                state={state}
                dispatch={dispatch}
                project={workspaceProject}
                openWorkflows={() => section('workflows', workspaceProject)}
              />
            ) : view === 'workflows' ? (
              <Workflows
                key={(workspaceProject ?? '') + (workflowId ?? '')}
                state={state}
                dispatch={dispatch}
                project={workspaceProject}
                workflowId={workflowId}
              />
            ) : view === 'tools' ? (
              <WorkspaceTools
                state={state}
                pending={pending}
                open={open}
                settings={!sidebar}
                openBoard={() => section('board')}
                openInbox={() => activity('')}
              />
            ) : briefing ? (
              <Home
                following={following.length}
                pending={actionable}
                unread={unread.length}
                resume={openResult}
                navigate={section}
                open={open}
                state={state}
                dispatch={dispatch}
                select={select}
                discuss={discuss}
                composer={composer}
                split={split}
              />
            ) : empty ? (
              <div className="start-content flex min-h-0 flex-1 flex-col">
                <div className="start-inner reading-column mx-auto flex flex-col items-center">
                  <BotAvatar id={botId} name={name} className="hero-orb size-[86px] text-3xl" />
                  <h2 className="mt-5 text-center font-semibold tracking-[-.04em]">
                    {project ? 'Ask about ' + projectNames[project] : 'How can I help?'}
                  </h2>
                  {project && (
                    <button
                      className="project-context"
                      onClick={() => section('projects', project)}
                    >
                      {profile?.brief && <span className="line-clamp-2">{profile.brief}</span>}
                      <span>
                        {profile?.brief ? 'Project brief included' : 'No project brief yet'} ·
                        Personal memory off
                      </span>
                    </button>
                  )}
                  {bot && !bot.coordinator && (
                    <p className="mt-2 line-clamp-3 max-w-sm text-center text-sm leading-relaxed text-muted-foreground">
                      {bot.role}
                    </p>
                  )}
                  {state.specialistScopes?.[botId] && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {projectAccess(state, botId)}
                    </p>
                  )}
                  {bot && !selection && !unavailable && (
                    <p role="status" className="mt-2 text-center text-sm text-muted-foreground">
                      Connect a model on your server to start chatting. Tasks and memory are ready.
                    </p>
                  )}
                  {project ? (
                    <div className="suggestions home-actions">
                      <button type="button" onClick={() => section('projects', project)}>
                        View project
                      </button>
                      <button type="button" onClick={() => section('board', project)}>
                        Open Board
                      </button>
                      <button type="button" onClick={() => section('workflows', project)}>
                        Project workflows
                      </button>
                    </div>
                  ) : (
                    <Suggestions open={open} />
                  )}
                </div>
                {/* Keep the live textarea and selection intact across folding and rotation. */}
                <div className="composer-wrap reading-column mx-auto">{composer}</div>
              </div>
            ) : (
              <>
                <Conversation
                  key={active}
                  jump={jump}
                  threadId={active}
                  botId={botId}
                  state={state}
                  turns={thread.data?.turns}
                  live={live}
                  dispatch={dispatch}
                  retry={thread.isError ? () => void thread.refetch() : undefined}
                />
                <div className="composer-wrap reading-column mx-auto">{composer}</div>
              </>
            )}
          </Suspense>
        </main>
      )}
      {inbox && (
        <div
          role={split ? 'complementary' : 'main'}
          className="desk inbox-pane flex min-h-0 min-w-0 flex-col"
        >
          {!split && notices}
          <Inbox
            key={inboxKey}
            focus={focus}
            project={inboxProject}
            changeProject={(scope) => {
              setFocus(undefined)
              filterInbox(scope)
            }}
            visible={inboxState}
            supplements={
              hasExtras ? (
                <>
                  <Questions state={inboxState} dispatch={dispatch} />
                  <MemoryConflicts state={inboxState} dispatch={dispatch} />
                  <SinceYouLeft state={inboxState} open={openResult} />
                </>
              ) : null
            }
            state={state}
            selected={channel}
            select={select}
            back={() => activity('')}
            close={() => navigate(privateView)}
            edit={setEdit}
            dispatch={dispatch}
            open={open}
            discuss={discuss}
            draft={drafts[channelId]}
          />
        </div>
      )}
      {reviewPanel && (
        <WorkReview
          selection={reviewPanel}
          state={state}
          dispatch={dispatch}
          close={() => setReviewPanel(undefined)}
          openBoard={openBoard}
        />
      )}
      {choosingResult && (
        <Panel title="Since you left" close={() => chooseResult(undefined)}>
          <SinceYouLeft state={state} open={openResult} kind={choosingResult} showEmpty />
          <Button
            className="mt-3 min-h-11 w-full"
            variant="outline"
            onClick={() => section('timeline')}
          >
            View recent runs
          </Button>
        </Panel>
      )}
      {tool && (
        <ToolPanel
          key={tool}
          conversationId={view === 'activity' ? channel?.id : undefined}
          tool={tool}
          taskId={taskId}
          state={tool === 'recipients' && project ? { ...state, bots: members } : state}
          dispatch={dispatch}
          open={(next) => {
            selectTask(undefined)
            open(next)
          }}
          appearance={appearance}
          begin={(id) => begin(id, tool === 'recipients' ? project : undefined)}
          botId={botId}
          selection={selection}
          choose={(value) => {
            choose(value)
            open(null)
          }}
        />
      )}
      {discussion && (
        <Panel title="Keep your draft?" close={() => confirmDiscussion('')}>
          <p className="text-sm leading-relaxed text-muted-foreground">
            You already have a private Piteser draft. Add this question below it and keep any
            selected files. You can edit everything before sending.
          </p>
          <p className="my-4 max-h-44 overflow-y-auto rounded-xl bg-secondary p-3 text-sm whitespace-pre-wrap">
            {discussion}
          </p>
          {combined.length > promptLimit && (
            <p role="alert" className="mb-3 text-sm">
              Shorten your private draft first to fit the message limit.
            </p>
          )}
          <div className="flex gap-2">
            <Button className="h-11 flex-1" variant="outline" onClick={() => confirmDiscussion('')}>
              Cancel
            </Button>
            <Button
              className="h-11 flex-1"
              disabled={combined.length > promptLimit}
              onClick={() => startDiscussion(combined)}
            >
              Add to draft
            </Button>
          </div>
        </Panel>
      )}
      {edit && (
        <EditRoom edit={edit} close={() => setEdit(null)} dispatch={dispatch} removed={removed} />
      )}
      {notice && (
        <div
          role="alert"
          className="notice pointer-events-none fixed z-[70] rounded-2xl bg-primary px-4 py-3 text-sm text-primary-foreground shadow-xl"
        >
          {notice}
        </div>
      )}
    </OpenBoard>
  )
}

// Accept bookmarks made by the old pairing flow only for known pages.
const resume = /^#console\/([a-z]+)(\?[^#]*)?$/.exec(location.hash)
if (resume?.[1] && isDomain(resume[1]))
  history.replaceState(null, '', domainPath(resume[1]) + (resume[2] ?? ''))
else if (location.pathname === '/' && !location.hash && sessionStorage.getItem('view') === 'board')
  history.replaceState(null, '', boardPath)

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queries}>
    <UpdateProvider>
      <App />
    </UpdateProvider>
  </QueryClientProvider>,
)
