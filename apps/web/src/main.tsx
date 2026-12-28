import './validation.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useQuery, QueryClientProvider } from '@tanstack/react-query'
import { ChevronDown, ChevronLeft, PanelLeftOpen, SquarePen, Sunrise, WifiOff } from 'lucide-react'
import { RunRejected } from '@piteser/ag-ui'
import {
  id as chatId,
  botLabel,
  model,
  promptLimit,
  type Command,
  type Model,
  type Workspace,
} from '@piteser/core'
import { z } from 'zod'
import { Button, cn, Panel } from '@piteser/ui'
import { api, queries, refresh, clearWorkspace } from './api.ts'
import { useMedia, useTheme, useViewport } from './device.ts'
import { Pair, Loading, Notifications, type Appearance } from './welcome.tsx'
import { BotAvatar, botDraft, coordinator, projectAccess } from './bots.tsx'
import { ToolPanel, type Tool } from './tools.tsx'
import {
  Sidebar,
  PrimaryNav,
  WorkspaceTools,
  RoomMenu,
  ReviewButton,
  EditRoom,
  type Edit,
  type Section,
} from './sidebar.tsx'
import { Home } from './home.tsx'
import { Activity } from './activity.tsx'
import { Board } from './board.tsx'
import { OpenBoard } from './handoff.tsx'
import { useFiles } from './attachments.tsx'
import { discardUploads } from './file-transfer.ts'
import { Composer, Conversation, Suggestions, type Streaming } from './chat.tsx'
import { UpdateProvider, UpdateBanner, UpdateSettings, useDrafts } from './updates.tsx'
import './styles.css'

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
  if (!session.data.paired) return <Pair onPaired={() => setOnboarding(true)} />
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
  const [offline, setOffline] = useState(!navigator.onLine)
  useEffect(() => {
    const events = new EventSource('/api/events')
    let reconnecting = false
    events.onopen = () => {
      setOffline(false)
      // Channel availability belongs to this server process, not the stored revision.
      if (reconnecting) void queries.invalidateQueries({ queryKey: ['workspace'] })
      reconnecting = false
    }
    events.onerror = () => {
      reconnecting = true
      setOffline(true)
      void queries.invalidateQueries({ queryKey: ['session'] })
    }
    events.addEventListener('revision', (event) => {
      if (queries.getQueryData<Workspace>(['workspace'])?.revision !== Number(event.data))
        void refresh()
    })
    events.addEventListener('models', () => void refresh())
    const foreground = () => {
      if (!document.hidden) void queries.invalidateQueries()
    }
    document.addEventListener('visibilitychange', foreground)
    return () => {
      events.close()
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
          offline={offline}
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
) {
  const [preferred, prefer] = useState<Model | undefined>(loadModel)
  const [pending, update] = useState(pendingRoomModels)
  const bot = state.bots.find((b) => b.id === botId)
  const key = empty ? botDraft(botId) : active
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
    if (bot?.coordinator) {
      prefer(next)
      localStorage.setItem('model', JSON.stringify(next))
    }
  }
  function clearChoice(id: string) {
    if (id === coordinator) {
      prefer(undefined)
      localStorage.removeItem('model')
    } else
      update((previous) => {
        const next = new Map(previous)
        next.delete(botDraft(id))
        return next
      })
  }
  useEffect(() => {
    // Drop an override when a saved turn reflects it or its room is gone.
    const ids = new Set(state.threads.map((room) => room.id))
    for (const b of state.bots) ids.add(botDraft(b.id))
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

function restore(state: Workspace) {
  const saved = sessionStorage.getItem('view')
  const threadId = sessionStorage.getItem('thread')
  const old = state.threads.find((item) => item.id === threadId)
  const channel = old && old.source !== 'web'
  // A legacy Rooms screen becomes a briefing. An explicitly opened channel
  // stays readable after OTA, but can no longer be a private send target.
  const view: View =
    saved === 'chat' && channel
      ? 'activity'
      : saved === 'chats' ||
          saved === 'chat' ||
          saved === 'activity' ||
          saved === 'board' ||
          saved === 'tools'
        ? saved
        : 'brief'
  return {
    view,
    chat: old?.source === 'web' ? old.id : '',
    activity: channel ? old.id : (sessionStorage.getItem('activity-thread') ?? ''),
  }
}

function Desk({
  appearance,
  state,
  offline,
  paused,
}: {
  appearance: Appearance
  state: Workspace
  offline: boolean
  paused: boolean
}) {
  const compact = useMedia('(max-width: 759px)')
  const inlineComposer = useMedia('(min-width: 550px)')
  const [collapsed, collapse] = useState(false)
  const [initial] = useState(() => restore(state))
  const [view, setView] = useState<View>(initial.view)
  const briefing = view === 'brief'
  const [channelId, showChannel] = useState(initial.activity)
  const channel = state.threads.find((item) => item.id === channelId && item.source !== 'web')
  const [discussion, confirmDiscussion] = useState('')
  const [tool, open] = useState<Tool | null>(null)
  const [edit, setEdit] = useState<Edit | null>(null)
  const [boardKey, resetBoard] = useState(0)
  const [notice, notify] = useState('')
  const [selected, setActive] = useState(initial.chat)
  useEffect(() => {
    // Migrate sessions that used the same slot for web and channel threads.
    if (!initial.chat && initial.activity) {
      sessionStorage.removeItem('thread')
      sessionStorage.setItem('activity-thread', initial.activity)
      sessionStorage.setItem('view', initial.view)
    }
  }, [initial])
  const active = briefing ? '' : selected
  const [newBot, setNewBot] = useState(
    () => chatId.safeParse(sessionStorage.getItem('chat-bot')).data ?? coordinator,
  )
  const [drafts, setDrafts] = useDrafts()
  // A late rejection must not replace a newer draft or follow the owner
  // into another room. Drop the ticket on the first edit to that draft.
  const recoverable = useRef(new Map<string, string>())
  const [runs, setRuns] = useState<Record<string, Streaming>>({})
  const connection = useRef(new AbortController())
  const pending = state.approvals.filter((item) => item.status === 'pending').length
  const summary = state.threads.find((t) => t.id === active && t.source === 'web')
  const live = runs[active]
  const thread = useQuery({
    queryKey: ['thread', active],
    queryFn: () => api.thread(active),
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
  const draft = summary ? active : botDraft(botId)
  const { bot, provider, selection, unavailable, choose, clearChoice, restoreChoice } =
    useRoomModel(state, active, botId, last, live, empty)
  const name = bot ? botLabel(bot) : (summary?.botName ?? live?.botName ?? 'Removed bot')
  const sidebar = !briefing && !compact && !collapsed
  const chat = view === 'chat' || (!compact && view === 'chats')
  const files = useFiles(
    draft,
    selection ? (provider?.attachmentTypes?.[selection.model] ?? []) : [],
    undefined,
    [chat || briefing, paused, botId, selection?.provider, selection?.model].join(':'),
    () => recoverable.current.delete(draft),
  )
  const previews = { ...drafts }
  const { retain } = files
  useEffect(() => {
    retain(
      new Set([
        ...state.threads.map((room) => room.id),
        ...state.bots.map((item) => botDraft(item.id)),
      ]),
    )
  }, [state.bots, state.threads, retain])
  for (const [id, items] of Object.entries(files.drafts)) {
    if (items.length && !previews[id]?.trim())
      previews[id] = items.map((item) => item.name).join(', ')
  }
  const navigate = useCallback((next: View) => {
    if (next === 'chats') collapse(false)
    setView(next)
    sessionStorage.setItem('view', next)
    open(null)
  }, [])
  const openBoard = useCallback(
    (id: string) => {
      sessionStorage.setItem('discussion', id)
      resetBoard((value) => value + 1)
      navigate('board')
    },
    [navigate],
  )
  const activity = useCallback(
    (id: string) => {
      showChannel(id)
      if (id) sessionStorage.setItem('activity-thread', id)
      else sessionStorage.removeItem('activity-thread')
      navigate('activity')
    },
    [navigate],
  )
  const select = useCallback(
    (id: string) => {
      const item = queries.getQueryData<Workspace>(['workspace'])?.threads.find((t) => t.id === id)
      if (item && item.source !== 'web') {
        activity(id)
        return
      }
      setActive(id)
      sessionStorage.setItem('thread', id)
      navigate('chat')
    },
    [navigate, activity],
  )
  function begin(id: string) {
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
  function section(next: Section) {
    if (next === 'activity') activity('')
    else if (next === 'chats' && !compact) {
      // In split view the private chat is already on screen. Keep it open
      // when folding the device, even if we returned through another tab.
      collapse(false)
      navigate('chat')
    } else navigate(next)
  }
  function openChatTool(key: Tool) {
    // The split view can show both the sidebar and the chat. Remember which pane
    // is being used if the device folds while a chat panel is open.
    if (view === 'chats') navigate('chat')
    open(key)
  }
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
    const activate = async (target: string) => {
      if (target === 'approvals') {
        if (document.querySelector('[role="dialog"]')) notify('A request needs your review.')
        else open('approvals')
      }
      if (target === 'brief') {
        await refresh()
        if (document.querySelector('[role="dialog"]')) notify('A Slack request needs review.')
        else navigate('brief')
      }
      if (target === 'board') {
        // A notification must not unmount an editor with unsaved input.
        if (document.querySelector('[role="dialog"]')) {
          notify('A Board discussion is ready.')
          return
        }
        sessionStorage.removeItem('discussion')
        resetBoard((value) => value + 1)
        navigate('board')
      }
      if (target === 'latest') {
        await refresh()
        if (document.querySelector('[role="dialog"]')) {
          notify('A new reply is ready.')
          return
        }
        const items = queries.getQueryData<Workspace>(['workspace'])?.threads ?? []
        const latest = items.toSorted((a, b) => b.updatedAt - a.updatedAt)[0]
        if (latest) select(latest.id)
      }
    }
    if (location.hash) {
      void activate(location.hash.slice(1))
      history.replaceState(null, '', location.pathname)
    }
    const listener = (event: MessageEvent) => void activate(event.data?.open)
    navigator.serviceWorker?.addEventListener('message', listener)
    return () => navigator.serviceWorker?.removeEventListener('message', listener)
  }, [navigate, select])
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
    if (!bot || !selection || runId || paused || files.busy || files.unsupported) return
    const attachments = files.files.length ? await files.upload() : []
    if (!attachments) return
    const threadId = empty ? crypto.randomUUID() : active
    const request = {
      threadId,
      runId: crypto.randomUUID(),
      prompt,
      botId,
      ...selection,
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
      setNewBot(coordinator)
      sessionStorage.setItem('chat-bot', coordinator)
    }
    files.forget()
    setDrafts((previous) => ({ ...previous, [draft]: '' }))
    if (empty && !bot.coordinator) clearChoice(bot.id)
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
        if (
          latest?.bots.some((item) => item.id === botId) &&
          (empty || latest.threads.some((item) => item.id === draft))
        ) {
          if (attachments.length) files.restore()
          setDrafts((previous) => ({ ...previous, [draft]: drafts[draft] ?? '' }))
          restoreChoice(selection)
        }
      }
      if (!connection.current.signal.aborted) notify((error as Error).message)
    } finally {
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
    setDrafts((previous) => {
      const next = { ...previous }
      delete next[id]
      return next
    })
    if (id === channelId) activity('')
    if (selected === id) {
      setNewBot(coordinator)
      sessionStorage.removeItem('chat-bot')
      setActive('')
      sessionStorage.removeItem('thread')
      if (compact && chat) navigate('chats')
    }
  }
  const primary = (
    <PrimaryNav section={view === 'chat' ? 'chats' : view} pending={pending} navigate={section} />
  )
  const chats = (
    <Sidebar
      state={state}
      active={chat ? active : ''}
      select={select}
      begin={begin}
      edit={setEdit}
      dispatch={dispatch}
      open={open}
      close={() => collapse(true)}
      compact={compact}
      drafts={previews}
      pending={pending}
    >
      {!compact && primary}
    </Sidebar>
  )
  const composer = bot ? (
    <Composer
      key={draft}
      files={files}
      brief={briefing}
      name={name}
      prompt={drafts[draft] ?? ''}
      setPrompt={(text) => {
        recoverable.current.delete(draft)
        if (view === 'chats') navigate('chat')
        setDrafts((previous) => ({ ...previous, [draft]: text }))
      }}
      provider={provider}
      unavailable={unavailable}
      selection={paused ? undefined : selection}
      running={!!runId}
      compact={compact}
      open={openChatTool}
      send={(prompt) => void send(prompt)}
      stop={() => {
        if (runId) void dispatch({ type: 'run.cancel', id: runId })
      }}
    />
  ) : (
    <div className="rounded-2xl bg-secondary p-4 text-sm">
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
  const reopen = !briefing && !compact && !sidebar && (
    <Button variant="ghost" size="icon" aria-label="Open sidebar" onClick={() => collapse(false)}>
      <PanelLeftOpen className="size-[18px]" />
    </Button>
  )
  return (
    <OpenBoard value={openBoard}>
      {sidebar && chats}
      <main
        className={cn(
          'flex h-full min-h-0 min-w-0 flex-1 flex-col',
          (chat || briefing || view === 'activity') && 'desk',
          briefing && 'home',
        )}
      >
        {chat ? (
          <header className="reading-column flex h-[60px] shrink-0 items-center gap-1">
            {compact ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label="Back to chats"
                onClick={() => navigate('chats')}
              >
                <ChevronLeft className="size-6" />
              </Button>
            ) : (
              reopen
            )}
            {empty ? (
              <h1 className="min-w-0 flex-1">
                <Button
                  className="h-11 max-w-full gap-2 px-1.5 text-base font-semibold"
                  variant="ghost"
                  aria-label="Choose a bot"
                  onClick={() => openChatTool('recipients')}
                >
                  <span className="min-w-0 truncate">{name}</span>
                  <ChevronDown className="size-4 text-muted-foreground" />
                </Button>
              </h1>
            ) : (
              <h1
                className={cn(
                  'min-w-0 flex-1 truncate tracking-tight',
                  compact ? 'text-[17px] font-semibold' : 'text-base font-medium',
                )}
              >
                <span className="block truncate">{summary?.title ?? live?.prompt}</span>
                <span className="block truncate text-xs font-normal tracking-normal text-muted-foreground">
                  {name}
                </span>
              </h1>
            )}
            {!sidebar && (
              <Button
                size="icon"
                variant="ghost"
                title="Briefing"
                aria-label="Briefing"
                onClick={() => navigate('brief')}
              >
                <Sunrise className="size-[20px]" />
              </Button>
            )}
            <ReviewButton pending={pending} open={open} />
            {!sidebar && summary && <RoomMenu room={summary} edit={setEdit} dispatch={dispatch} />}
            {(!compact || !empty) && (
              <Button
                size="icon"
                variant="ghost"
                aria-label="Start a new chat"
                onClick={() => begin(bot?.id ?? coordinator)}
              >
                <SquarePen className="size-[21px]" />
              </Button>
            )}
          </header>
        ) : (
          reopen
        )}
        {!tool && !edit && <UpdateBanner />}
        {offline && (
          <div
            role="status"
            className="flex items-center justify-center gap-2 bg-secondary px-4 py-2 text-center text-sm"
          >
            <WifiOff className="size-4" />
            Reconnecting…
          </div>
        )}
        {briefing ? (
          <Home
            state={state}
            drafts={previews}
            begin={begin}
            open={open}
            dispatch={dispatch}
            select={select}
            navigate={section}
            discuss={discuss}
            composer={composer}
          />
        ) : view === 'activity' ? (
          <Activity
            state={state}
            selected={channel}
            select={activity}
            edit={setEdit}
            dispatch={dispatch}
            open={open}
            discuss={discuss}
            draft={drafts[channelId]}
          />
        ) : view === 'board' ? (
          <Board key={boardKey} state={state} dispatch={dispatch} />
        ) : view === 'tools' ? (
          <WorkspaceTools state={state} pending={pending} open={open} settings={!sidebar} />
        ) : !chat ? (
          chats
        ) : empty ? (
          <div className="start-content flex min-h-0 flex-1 flex-col">
            <div className="start-inner reading-column mx-auto flex flex-col items-center">
              <BotAvatar id={botId} name={name} className="hero-orb size-[86px] text-3xl" />
              <h2 className="mt-5 text-center font-semibold tracking-[-.04em]">How can I help?</h2>
              {bot && !bot.coordinator && (
                <p className="mt-2 line-clamp-3 max-w-sm text-center text-sm leading-relaxed text-muted-foreground">
                  {bot.role}
                </p>
              )}
              {state.specialistScopes?.[botId] && (
                <p className="mt-1 text-xs text-muted-foreground">{projectAccess(state, botId)}</p>
              )}
              {bot && !selection && !unavailable && (
                <p role="status" className="mt-2 text-center text-sm text-muted-foreground">
                  Connect a model on your server to start chatting. Tasks and memory are ready.
                </p>
              )}
              {inlineComposer && <div className="mt-7 w-full">{composer}</div>}
              <Suggestions open={openChatTool} />
            </div>
            {!inlineComposer && (
              <div className="composer-wrap reading-column mx-auto">{composer}</div>
            )}
          </div>
        ) : (
          <>
            <Conversation
              key={active}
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
        {compact && !chat && !briefing && primary}
      </main>
      {tool && (
        <ToolPanel
          key={tool}
          conversationId={view === 'activity' ? channel?.id : undefined}
          tool={tool}
          state={state}
          dispatch={dispatch}
          open={open}
          appearance={appearance}
          begin={begin}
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

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queries}>
    <UpdateProvider>
      <App />
    </UpdateProvider>
  </QueryClientProvider>,
)
