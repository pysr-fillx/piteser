import { useState, type ReactNode } from 'react'
import {
  ArrowRight,
  History,
  Sunrise,
  Blocks,
  ChevronRight,
  ClipboardCheck,
  Ellipsis,
  LayoutList,
  MessagesSquare,
  Paperclip,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Search,
  SearchX,
  Send,
  Settings,
  SquarePen,
  Trash2,
} from 'lucide-react'
import type { ThreadSummary, Workspace } from '@piteser/core'
import { Button, cn, Menu, Panel } from '@piteser/ui'
import { Orb } from './welcome.tsx'
import { BotAvatar, BotShortcuts, botDraft, coordinator } from './bots.tsx'
import { type Dispatch, type Tool, tools } from './tools.tsx'

export type Section = 'brief' | 'chats' | 'activity' | 'board' | 'tools'
export type Edit = { action: 'rename' | 'delete'; room: ThreadSummary }
type Open = (tool: Tool) => void
type Actions = { edit: (edit: Edit) => void; dispatch: Dispatch }

const sections = [
  { id: 'brief', label: 'Briefing', icon: Sunrise },
  { id: 'chats', label: 'Chats', icon: MessagesSquare },
  { id: 'activity', label: 'Activity', icon: History },
  { id: 'board', label: 'Board', icon: LayoutList },
  { id: 'tools', label: 'Tools', icon: Blocks },
] as const

export function PrimaryNav({
  section,
  navigate,
  pending,
}: {
  section: Section
  navigate: (section: Section) => void
  pending: number
}) {
  return (
    <nav
      aria-label="Primary"
      className="primary-nav grid shrink-0 grid-cols-5 border-t px-1 py-1.5"
    >
      {sections.map(({ id, label, icon: Icon }) => (
        <Button
          key={id}
          variant="ghost"
          aria-current={section === id ? 'page' : undefined}
          className="text-muted-foreground aria-[current=page]:bg-accent aria-[current=page]:font-semibold aria-[current=page]:text-foreground"
          onClick={() => navigate(id)}
        >
          <span className="relative">
            <Icon className="size-[21px]" />
            {id === 'brief' && pending > 0 && (
              <span
                aria-hidden
                className="absolute -top-0.5 -right-1 size-2 rounded-full bg-amber-500"
              />
            )}
          </span>
          {label}
        </Button>
      ))}
    </nav>
  )
}

export function ReviewButton({ pending, open }: { pending: number; open: Open }) {
  if (!pending) return null
  return (
    <Button
      size="icon"
      className="relative"
      variant="ghost"
      aria-label={'Review approvals, ' + pending + ' pending'}
      onClick={() => open('approvals')}
    >
      <ClipboardCheck className="size-5" />
      <span className="absolute top-1 right-1 size-2.5 rounded-full border-2 border-background bg-amber-500" />
    </Button>
  )
}

export function RoomMenu({ room, edit, dispatch }: Actions & { room: ThreadSummary }) {
  if (room.running) return null
  return (
    <Menu
      trigger={
        <Button
          aria-label={'Chat options for ' + room.title}
          size="icon"
          variant="ghost"
          className="text-muted-foreground"
        >
          <Ellipsis className="size-5" />
        </Button>
      }
      items={[
        {
          label: room.pinned ? 'Unpin chat' : 'Pin chat',
          icon: room.pinned ? <PinOff /> : <Pin />,
          onSelect: () => void dispatch({ type: 'thread.pin', id: room.id, pinned: !room.pinned }),
        },
        {
          label: 'Rename chat',
          icon: <Pencil />,
          onSelect: () => edit({ action: 'rename', room }),
        },
        {
          label: 'Delete chat',
          icon: <Trash2 />,
          danger: true,
          onSelect: () => edit({ action: 'delete', room }),
        },
      ]}
    />
  )
}

export function EditRoom({
  edit: { action, room },
  close,
  dispatch,
  removed,
}: {
  edit: Edit
  close: () => void
  dispatch: Dispatch
  removed: (id: string) => void
}) {
  const [name, setName] = useState(room.title)
  const [busy, setBusy] = useState(false)
  const rename = action === 'rename'
  const title = name.trim()
  const disabled = busy || (rename && (!title || title === room.title))
  async function submit() {
    if (disabled) return
    setBusy(true)
    const ok = await dispatch(
      rename
        ? { type: 'thread.rename', id: room.id, title }
        : { type: 'thread.delete', id: room.id },
    )
    if (ok) {
      if (!rename) removed(room.id)
      close()
    } else setBusy(false)
  }
  return (
    <Panel title={rename ? 'Rename chat' : 'Delete this chat?'} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
        className="space-y-5"
      >
        {rename ? (
          <input
            aria-label="Chat name"
            className="field h-12"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            required
          />
        ) : (
          <p className="text-sm leading-relaxed text-muted-foreground">
            This deletes <strong>{room.title}</strong>, its review history and any memories Piteser
            learned here on all devices. Tasks and memories you saved or edited are kept.
            {room.source !== 'web' && ' The original channel messages are kept.'}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="button" className="h-11 flex-1" variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            type="submit"
            className="h-11 flex-1"
            variant={rename ? 'default' : 'destructive'}
            disabled={disabled}
            onPointerDown={(event) => event.preventDefault()}
          >
            {rename ? 'Save' : 'Delete chat'}
          </Button>
        </div>
      </form>
    </Panel>
  )
}

function preview(room: ThreadSummary) {
  return room.preview?.replace(/(\*\*|__|~~|`)(.+?)\1/g, '$2') || 'No messages yet'
}

function time(stamp: number) {
  const date = new Date(stamp)
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function Sidebar({
  state,
  active,
  select,
  begin,
  open,
  close,
  compact,
  drafts,
  pending,
  children,
  ...actions
}: Actions & {
  state: Workspace
  active: string
  select: (id: string) => void
  begin: (id: string) => void
  open: Open
  close: () => void
  compact: boolean
  drafts: Record<string, string>
  pending: number
  children?: ReactNode
}) {
  const [filter, set] = useState('')
  const query = filter.trim().toLowerCase()
  const names = new Map(state.bots.map((b) => [b.id, b.name]))
  const recipient = (room: ThreadSummary) =>
    names.get(room.botId ?? coordinator) ?? room.botName ?? 'Removed bot'
  const chats = state.threads.filter((room) => room.source === 'web')
  const rooms = chats
    .filter((room) =>
      [room.title, room.preview, recipient(room), drafts[room.id]].some((item) =>
        item?.toLowerCase().includes(query),
      ),
    )
    .toSorted((a, b) => b.updatedAt - a.updatedAt)
  const grouped = [
    { label: 'Pinned', items: rooms.filter((room) => room.pinned) },
    { label: 'Recent', items: rooms.filter((room) => !room.pinned) },
  ]
  const pendingDrafts = state.bots.filter((b) => drafts[botDraft(b.id)]?.trim())
  const empty = !chats.length && !pendingDrafts.length
  const results = pendingDrafts.filter((b) =>
    ('new chat ' + b.name + ' ' + drafts[botDraft(b.id)]).toLowerCase().includes(query),
  )
  return (
    <aside className="sidebar flex min-h-0 flex-col" aria-label="Private chats">
      <header className="flex shrink-0 items-center gap-1 px-3 py-2">
        {!compact && <Orb className="ml-1 size-7" />}
        {compact ? (
          <h1 className="mr-auto ml-2 text-[30px] font-semibold tracking-[-.04em]">Chats</h1>
        ) : (
          <span className="mr-auto ml-1 text-[19px] font-semibold tracking-tight">Piteser</span>
        )}
        {compact && <ReviewButton pending={pending} open={open} />}
        <Button size="icon" variant="ghost" aria-label="Settings" onClick={() => open('settings')}>
          <Settings className="size-5" />
        </Button>
        {!compact ? (
          <Button
            size="icon"
            variant="ghost"
            className="text-muted-foreground"
            aria-label="Close sidebar"
            onClick={close}
          >
            <PanelLeftClose className="size-[18px]" />
          </Button>
        ) : (
          !empty && (
            <Button size="icon" aria-label="New chat" onClick={() => begin(coordinator)}>
              <SquarePen className="size-5" />
            </Button>
          )
        )}
      </header>
      {!compact && (
        <div className="flex items-center justify-between px-4 pt-2 pb-3">
          <h2 className="text-2xl font-semibold tracking-tight">Chats</h2>
          <Button className="h-10 rounded-full" onClick={() => begin(coordinator)}>
            <SquarePen />
            New chat
          </Button>
        </div>
      )}
      {!empty && (
        <div className="relative mx-4 mb-2">
          <Search className="pointer-events-none absolute top-3.5 left-3.5 size-4 text-muted-foreground" />
          <input
            className="h-11 w-full rounded-2xl bg-secondary pr-3 pl-10 text-sm placeholder:text-muted-foreground"
            type="search"
            aria-label="Search chats"
            placeholder="Search chats"
            value={filter}
            onChange={(e) => set(e.target.value)}
          />
        </div>
      )}
      {!query && (
        <BotShortcuts bots={state.bots} drafts={drafts} begin={begin} manage={() => open('bots')} />
      )}
      <div className="room-list min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
        {empty ? (
          compact ? (
            <div className="flex min-h-full flex-col items-center justify-center px-4 py-6 text-center">
              <Orb className="hero-orb mb-5 size-20" />
              <h2 className="text-2xl font-semibold tracking-tight">Start a conversation</h2>
              <p className="mt-2 text-sm text-muted-foreground">
                Your conversations will appear here.
              </p>
              <Button size="lg" className="mt-6 rounded-full" onClick={() => begin(coordinator)}>
                New chat
                <ArrowRight className="size-5" />
              </Button>
            </div>
          ) : (
            <p className="px-2 py-4 text-sm leading-relaxed text-muted-foreground">
              Your conversations will appear here.
            </p>
          )
        ) : (
          !rooms.length &&
          !results.length && (
            <p
              role="status"
              className="flex flex-col items-center gap-3 px-2 py-8 text-center text-sm text-muted-foreground"
            >
              <SearchX />
              No chats found.
            </p>
          )
        )}
        {results.map((b) => (
          <button
            key={b.id}
            className="flex w-full items-center gap-3 rounded-2xl px-2 py-3 text-left hover:bg-accent"
            onClick={() => begin(b.id)}
            aria-label={'Resume draft with ' + b.name}
          >
            <span className="grid size-11 shrink-0 place-items-center rounded-full bg-accent">
              <Pencil className="size-5" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">New chat · {b.name}</span>
              <span className="block truncate text-sm text-muted-foreground">
                {drafts[botDraft(b.id)]}
              </span>
            </span>
          </button>
        ))}
        {grouped.map(
          ({ label, items }) =>
            items.length > 0 && (
              <section key={label} aria-label={label}>
                <h3 className="section-label flex items-center gap-1 px-2 pt-3 pb-1">
                  {label === 'Pinned' && <Pin className="size-3.5" />}
                  {label}
                </h3>
                {items.map((room) => {
                  const unsent = drafts[room.id]?.trim()
                  const selected = !compact && room.id === active
                  return (
                    <div
                      key={room.id}
                      className={cn(
                        'flex items-center rounded-2xl hover:bg-accent',
                        selected && 'bg-accent',
                      )}
                    >
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-2xl py-3 pl-2 text-left"
                        onClick={() => select(room.id)}
                        aria-label={'Open chat ' + room.title}
                        aria-current={selected ? 'page' : undefined}
                      >
                        <BotAvatar
                          id={room.botId ?? coordinator}
                          name={recipient(room)}
                          className="room-avatar shrink-0"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className="room-title min-w-0 flex-1 truncate font-semibold tracking-tight">
                              {room.title}
                            </span>
                            <time
                              className="shrink-0 text-[11px] text-muted-foreground"
                              dateTime={new Date(room.updatedAt).toISOString()}
                            >
                              {time(room.updatedAt)}
                            </time>
                          </span>
                          <span className="room-preview mt-0.5 block truncate text-muted-foreground">
                            <span className="font-medium">{recipient(room)} · </span>
                            {unsent ? (
                              <>
                                <span className="font-medium text-destructive">Draft · </span>
                                {unsent}
                              </>
                            ) : room.running ? (
                              'Thinking…'
                            ) : (
                              preview(room)
                            )}
                          </span>
                        </span>
                      </button>
                      {room.running ? (
                        <span className="thinking mx-5 text-muted-foreground" aria-hidden />
                      ) : (
                        <RoomMenu room={room} {...actions} />
                      )}
                    </div>
                  )
                })}
              </section>
            ),
        )}
      </div>
      {children}
    </aside>
  )
}

export function WorkspaceTools({
  state,
  open,
  pending,
  settings,
}: {
  state: Workspace
  open: Open
  pending: number
  settings: boolean
}) {
  const openTasks = state.tasks.filter((item) => !item.done).length
  const descriptions = {
    bots: state.bots.length + ' bots · Manage roles and models',
    tasks: openTasks ? openTasks + ' open' : 'Plan and track your work',
    memory:
      state.automaticMemory === undefined
        ? state.memories.length + ' saved'
        : state.memories.length +
          (state.automaticMemory ? ' saved · Learning on' : ' saved · Learning paused'),
    approvals: pending ? pending + ' waiting for review' : 'Review requests and past decisions',
    search: 'Search your connected apps',
  }
  const colors = {
    bots: 'bg-rose-500/10 text-rose-600 dark:text-rose-300',
    tasks: 'bg-blue-500/10 text-blue-600 dark:text-blue-300',
    memory: 'bg-violet-500/10 text-violet-600 dark:text-violet-300',
    approvals: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
    search: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="mx-auto max-w-xl px-4 pt-3 pb-6">
        <div className="mb-4 flex items-center justify-between">
          <h1 className="text-[30px] font-semibold tracking-[-.04em]">Tools</h1>
          {settings && (
            <Button
              variant="ghost"
              aria-label="Settings"
              size="icon"
              onClick={() => open('settings')}
            >
              <Settings className="size-5" />
            </Button>
          )}
        </div>
        <nav aria-label="Workspace tools">
          {tools.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              className="flex w-full items-center gap-3 rounded-2xl px-2 py-3 text-left hover:bg-secondary"
              aria-label={label}
              onClick={() => open(key)}
            >
              <span
                className={cn('grid size-11 shrink-0 place-items-center rounded-2xl', colors[key])}
              >
                <Icon className="size-[22px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{label}</span>
                <span className="text-sm text-muted-foreground">{descriptions[key]}</span>
              </span>
              <ChevronRight className="size-4 text-muted-foreground" />
            </button>
          ))}
        </nav>
        <div className="mt-3 border-t pt-4">
          <h2 className="section-label mb-1 px-2">Messaging channels</h2>
          <button
            className="flex w-full items-center gap-3 rounded-2xl px-2 py-3 text-left hover:bg-secondary"
            aria-label="Channel files"
            onClick={() => open('channel-files')}
          >
            <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-indigo-500/10 text-indigo-700 dark:text-indigo-300">
              <Paperclip className="size-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">Channel files</span>
              <span className="text-sm text-muted-foreground">Slack and Telegram bot messages</span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </button>
        </div>
        <div className="mt-3 border-t pt-4">
          <h2 className="section-label mb-1 px-2">Private account</h2>
          <button
            className="flex w-full items-center gap-3 rounded-2xl px-2 py-3 text-left hover:bg-secondary"
            aria-label="Telegram · Scribe"
            onClick={() => open('telegram')}
          >
            <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-sky-500/10 text-sky-700 dark:text-sky-300">
              <Send className="size-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">Telegram · Scribe</span>
              <span className="text-sm text-muted-foreground">
                Approve rooms and review each send
              </span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </button>
        </div>
      </div>
    </div>
  )
}
