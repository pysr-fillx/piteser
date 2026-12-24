import './validation.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useQuery, QueryClientProvider } from '@tanstack/react-query'
import { ChevronLeft, PanelLeftOpen, SquarePen, WifiOff } from 'lucide-react'
import { model, type Command, type Model, type Workspace } from '@piteser/core'
import { Button, cn } from '@piteser/ui'
import { api, queries, refresh, clearWorkspace } from './api.ts'
import { useMedia, useTheme, useViewport } from './device.ts'
import { Pair, Loading, Notifications, Orb, type Appearance } from './welcome.tsx'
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
import { Board } from './board.tsx'
import { Composer, Conversation, Suggestions, type Streaming } from './chat.tsx'
import { UpdateProvider, UpdateBanner, useDrafts } from './updates.tsx'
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
  const workspace = useQuery({ queryKey: ['workspace'], queryFn: api.workspace })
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
  if (!workspace.data)
    return <Loading {...(workspace.isError ? { retry: () => void workspace.refetch() } : {})} />
  return <Desk appearance={appearance} state={workspace.data} offline={offline} />
}

function loadModel() {
  try {
    return model.safeParse(JSON.parse(localStorage.getItem('model') ?? 'null')).data
  } catch {
    return
  }
}
type View = Section | 'chat'

function lastView(compact: boolean): View {
  const saved = sessionStorage.getItem('view')
  if (saved === 'rooms' || saved === 'chat' || saved === 'board' || saved === 'tools') return saved
  return compact && !sessionStorage.getItem('thread') ? 'rooms' : 'chat'
}

function Desk({
  appearance,
  state,
  offline,
}: {
  appearance: Appearance
  state: Workspace
  offline: boolean
}) {
  const compact = useMedia('(max-width: 759px)')
  const [collapsed, collapse] = useState(false)
  const [view, setView] = useState<View>(() => lastView(compact))
  const [tool, open] = useState<Tool | null>(null)
  const [edit, setEdit] = useState<Edit | null>(null)
  const [boardKey, resetBoard] = useState(0)
  const [notice, notify] = useState('')
  const [preferred, prefer] = useState<Model | undefined>(loadModel)
  const [active, setActive] = useState(() => sessionStorage.getItem('thread') ?? '')
  const [drafts, setDrafts] = useDrafts()
  const [runs, setRuns] = useState<Record<string, Streaming>>({})
  const connection = useRef(new AbortController())
  const pending = state.approvals.filter((item) => item.status === 'pending').length
  const provider =
    state.providers.find(
      (p) => p.available && p.id === preferred?.provider && p.models.includes(preferred.model),
    ) ?? state.providers.find((p) => p.available)
  const selection = provider
    ? {
        provider: provider.id,
        model:
          preferred?.provider === provider.id && provider.models.includes(preferred.model)
            ? preferred.model
            : provider.defaultModel,
      }
    : undefined
  const summary = state.threads.find((t) => t.id === active)
  const live = runs[active]
  const thread = useQuery({
    queryKey: ['thread', active],
    queryFn: () => api.thread(active),
    enabled: Boolean(summary),
  })
  const last = thread.data?.turns.at(-1)
  const runId = live?.runId ?? (last?.status === 'running' ? last.id : undefined)
  const empty = !summary && !live
  const sidebar = !compact && !collapsed
  const chat = view === 'chat' || (!compact && view === 'rooms')
  const navigate = useCallback((next: View) => {
    setView(next)
    sessionStorage.setItem('view', next)
    open(null)
  }, [])
  const select = useCallback(
    (id: string) => {
      setActive(id)
      sessionStorage.setItem('thread', id)
      navigate('chat')
    },
    [navigate],
  )
  function choose(value: Model) {
    prefer(value)
    localStorage.setItem('model', JSON.stringify(value))
    open(null)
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
      if (target === 'approvals') open('approvals')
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
        select(queries.getQueryData<Workspace>(['workspace'])?.threads[0]?.id ?? '')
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
    try {
      await api.dispatch(command)
      await refresh()
      return true
    } catch (error) {
      notify((error as Error).message)
      void refresh()
      return false
    }
  }
  async function send(prompt: string) {
    if (!selection || runId) return
    const threadId = empty ? crypto.randomUUID() : active
    const request = { threadId, runId: crypto.randomUUID(), prompt, ...selection }
    const current = { ...request, reply: '', createdAt: Date.now() }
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
      if (!connection.current.signal.aborted) notify((error as Error).message)
    } finally {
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
    setDrafts((previous) => {
      const next = { ...previous }
      delete next[id]
      return next
    })
    if (active === id) {
      setActive('')
      sessionStorage.removeItem('thread')
      if (compact && chat) navigate('rooms')
    }
  }
  const primary = (
    <PrimaryNav
      section={chat ? 'rooms' : view}
      pending={pending}
      navigate={(section) => navigate(section === 'rooms' && !compact ? 'chat' : section)}
    />
  )
  const rooms = (
    <Sidebar
      state={state}
      active={chat ? active : ''}
      select={select}
      edit={setEdit}
      dispatch={dispatch}
      open={open}
      close={() => collapse(true)}
      compact={compact}
      drafts={drafts}
      pending={pending}
    >
      {!compact && primary}
    </Sidebar>
  )
  const composer = (
    <Composer
      key={active}
      prompt={drafts[active] ?? ''}
      setPrompt={(text) => {
        if (view === 'rooms') navigate('chat')
        setDrafts((previous) => ({ ...previous, [active]: text }))
      }}
      provider={provider}
      selection={selection}
      running={!!runId}
      compact={compact}
      open={open}
      send={(prompt) => void send(prompt)}
      stop={() => {
        if (runId) void dispatch({ type: 'run.cancel', id: runId })
      }}
    />
  )
  const reopen = !compact && !sidebar && (
    <Button variant="ghost" size="icon" aria-label="Open sidebar" onClick={() => collapse(false)}>
      <PanelLeftOpen className="size-[18px]" />
    </Button>
  )
  return (
    <>
      {sidebar && rooms}
      <main className={cn('flex h-full min-h-0 min-w-0 flex-1 flex-col', chat && 'desk')}>
        {chat ? (
          <header className="flex h-16 shrink-0 items-center gap-1 px-2">
            {compact ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label="Back to Rooms"
                onClick={() => navigate('rooms')}
              >
                <ChevronLeft className="size-6" />
              </Button>
            ) : (
              reopen
            )}
            <h1
              className={cn(
                'min-w-0 flex-1 truncate tracking-tight',
                compact ? 'text-[17px] font-semibold' : 'pl-2 text-[15px] font-medium',
              )}
            >
              {summary?.title ?? live?.prompt ?? 'New chat'}
            </h1>
            <ReviewButton pending={pending} open={open} />
            {!sidebar && summary && <RoomMenu room={summary} edit={setEdit} dispatch={dispatch} />}
            {(!compact || !empty) && (
              <Button
                size="icon"
                variant="ghost"
                aria-label="Start a new chat"
                onClick={() => select('')}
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
        {view === 'board' ? (
          <Board key={boardKey} state={state} dispatch={dispatch} />
        ) : view === 'tools' ? (
          <WorkspaceTools state={state} pending={pending} open={open} settings={!sidebar} />
        ) : !chat ? (
          rooms
        ) : empty ? (
          <div className="start-content flex min-h-0 flex-1 flex-col">
            <div className="start-inner reading-column mx-auto flex flex-col items-center">
              <Orb className="hero-orb size-[86px]" />
              <h2 className="mt-5 text-center font-semibold tracking-[-.04em]">How can I help?</h2>
              {!selection && (
                <p role="status" className="mt-2 text-center text-sm text-muted-foreground">
                  Connect a model on your server to start chatting. Tasks and memory are ready.
                </p>
              )}
              {!compact && <div className="mt-7 w-full">{composer}</div>}
              <Suggestions open={open} />
            </div>
            {compact && <div className="composer-wrap reading-column mx-auto">{composer}</div>}
          </div>
        ) : (
          <>
            <Conversation
              key={active}
              state={state}
              turns={thread.data?.turns}
              live={live}
              dispatch={dispatch}
              retry={thread.isError ? () => void thread.refetch() : undefined}
            />
            <div className="composer-wrap reading-column mx-auto">{composer}</div>
          </>
        )}
        {compact && !chat && primary}
      </main>
      {tool && (
        <ToolPanel
          key={tool}
          tool={tool}
          state={state}
          dispatch={dispatch}
          open={open}
          appearance={appearance}
          selection={selection}
          choose={choose}
        />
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
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queries}>
    <UpdateProvider>
      <App />
    </UpdateProvider>
  </QueryClientProvider>,
)
