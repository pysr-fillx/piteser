import { domainPath, type Domain } from '@piteser/core/operations'
import { useState, type ReactNode } from 'react'
import {
  Activity,
  Blocks,
  CalendarClock,
  ChevronDown,
  FolderKanban,
  PanelsTopLeft,
  MessagesSquare,
  Ellipsis,
  Inbox,
  House,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Search,
  SearchX,
  Settings,
  SquarePen,
  Trash2,
  UsersRound,
  X,
} from 'lucide-react'
import {
  botLabel,
  projectKey,
  projectNames,
  type ProjectKey,
  type ThreadSummary,
  type Workspace,
} from '@piteser/core'
import { Button, cn, Menu, Panel, Wordmark } from '@piteser/ui'
import { BotAvatar, BotShortcuts, botDraft, coordinator } from './bots.tsx'
import type { Dispatch, Tool } from './tools.tsx'

import { HistorySearch } from './history-search.tsx'
import type { TurnTarget } from './continuity.tsx'

export const sections = [
  'brief',
  'activity',
  'tools',
  'projects',
  'workflows',
  'schedules',
  'timeline',
] as const
export type Section = (typeof sections)[number]
const destinations = [
  ['brief', 'Briefing', House],
  ['work', 'Work', PanelsTopLeft],
  ['projects', 'Projects', FolderKanban],
  ['intake', 'Intake', MessagesSquare],
  ['automations', 'Automations', CalendarClock],
  ['agents', 'Agents', UsersRound],
  ['tools', 'Tools', Blocks],
  ['timeline', 'Timeline', Activity],
] as const
export type Edit = { action: 'rename' | 'delete'; room: ThreadSummary }
type Open = (tool: Tool) => void
type Actions = { edit: (edit: Edit) => void; dispatch: Dispatch }

export function RoomMenu({ room, edit, dispatch }: Actions & { room: ThreadSummary }) {
  if (room.running) return null
  return (
    <Menu
      trigger={
        <Button
          aria-label={'Chat options for ' + room.title}
          size="icon"
          variant="ghost"
          className="size-[44px] text-muted-foreground"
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
  jumpToTurn,
  begin,
  open,
  close,
  compact,
  drafts,
  section,
  domain,
  insights,
  navigate,
  notices,
  ...actions
}: Actions & {
  state: Workspace
  active: string
  select: (id: string) => void
  jumpToTurn: (target: TurnTarget, quote?: string) => void
  begin: (id: string, project?: ProjectKey) => void
  open: Open
  close: () => void
  compact: boolean
  drafts: Record<string, string>
  section: Section | 'chat' | 'dashboard'
  domain: Domain | undefined
  insights: ReactNode
  navigate: (view: Section) => void
  notices: ReactNode
}) {
  const current =
    domain === 'activity'
      ? 'timeline'
      : (domain ?? (section === 'workflows' || section === 'schedules' ? 'automations' : section))
  const [filter, set] = useState('')
  const query = filter.trim().toLowerCase()
  const names = new Map(state.bots.map((b) => [b.id, botLabel(b)]))
  const recipient = (room: ThreadSummary) =>
    names.get(room.botId ?? coordinator) ?? room.botName ?? 'Removed bot'
  const chats = state.threads.filter((room) => room.source === 'web')
  const rooms = chats
    .filter((room) =>
      [
        room.title,
        room.preview,
        recipient(room),
        room.project && projectNames[room.project],
        drafts[room.id],
      ].some((item) => item?.toLowerCase().includes(query)),
    )
    .toSorted((a, b) => b.updatedAt - a.updatedAt)
  const grouped = [
    { label: 'Pinned', items: rooms.filter((room) => room.pinned) },
    { label: 'Recent', items: rooms.filter((room) => !room.pinned) },
  ]
  const pendingDrafts = state.bots.flatMap((bot) =>
    [undefined, ...projectKey.options].flatMap((project) => {
      const key = botDraft(bot.id, project)
      const value = drafts[key]
      const title = botLabel(bot) + (project ? ' · ' + projectNames[project] : '')
      return value?.trim() ? [{ bot, key, project, title, value }] : []
    }),
  )
  const unread = new Set(
    state.unread?.filter((record) => record.kind === 'thread').map((record) => record.id),
  )
  const empty = !chats.length && !pendingDrafts.length
  const results = pendingDrafts.filter(({ title, value }) =>
    ('new chat ' + title + ' ' + value).toLowerCase().includes(query),
  )
  return (
    <aside className="sidebar flex min-h-0 flex-col" aria-label="Private chats">
      <header className="flex shrink-0 items-center gap-1 px-3 py-2">
        <Button
          variant="ghost"
          aria-label="Piteser home"
          className="mr-auto h-[44px] min-w-0 shrink px-2"
          onClick={() => navigate('brief')}
        >
          <Wordmark />
        </Button>
        <Button size="icon" variant="ghost" aria-label="Close sidebar" onClick={close}>
          {compact ? <X className="size-[20px]" /> : <PanelLeftClose className="size-[18px]" />}
        </Button>
      </header>
      {notices}
      <Button
        className="create-chat"
        onClick={() => {
          set('')
          begin(coordinator)
        }}
      >
        <SquarePen className="size-[17px]" />
        New chat
      </Button>
      <div className="room-list min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
        {!query && (
          <>
            <nav aria-label="Workspace" className="workspace-nav">
              {compact && (
                <button type="button" className="rail-link" onClick={() => navigate('activity')}>
                  <Inbox /> Inbox
                </button>
              )}
              {destinations.map(([id, label, Icon]) => {
                const props = {
                  className: 'rail-link',
                  'aria-current': current === id ? ('page' as const) : undefined,
                }
                const content = (
                  <>
                    <Icon aria-hidden /> {label}
                  </>
                )
                return id === 'work' ||
                  id === 'agents' ||
                  id === 'intake' ||
                  id === 'automations' ? (
                  <a key={id} href={domainPath(id)} {...props}>
                    {content}
                  </a>
                ) : (
                  <button type="button" key={id} {...props} onClick={() => navigate(id)}>
                    {content}
                  </button>
                )
              })}
            </nav>
            {insights}
            <details open className="agent-directory">
              <summary className="rail-heading">
                Message an agent <ChevronDown aria-hidden />
              </summary>
              <BotShortcuts
                bots={state.bots}
                drafts={drafts}
                begin={begin}
                manage={() => open('bots')}
              />
            </details>
          </>
        )}
        <div className="chat-search">
          <h1>Chats</h1>
          {!empty && (
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-[15px] -translate-y-1/2 text-muted-foreground" />
              <input
                className="h-10 w-full rounded-xl border bg-background pr-2 pl-8 text-base placeholder:text-muted-foreground"
                type="search"
                aria-label="Search chats"
                placeholder="Search chats"
                value={filter}
                onChange={(e) => {
                  set(e.target.value)
                  e.currentTarget.closest('.room-list')?.scrollTo(0, 0)
                }}
              />
            </div>
          )}
        </div>
        {query && (
          <HistorySearch
            query={filter.trim()}
            state={state}
            open={(target, quote) => {
              set('')
              jumpToTurn(target, quote)
            }}
          />
        )}
        {empty ? (
          <p className="px-2 py-2 text-[13px] text-muted-foreground">
            Your conversations will appear here.
          </p>
        ) : (
          !rooms.length &&
          !results.length && (
            <p
              role="status"
              className="no-chat-matches flex flex-col items-center gap-3 px-2 py-8 text-center text-sm text-muted-foreground"
            >
              <SearchX />
              No chats found.
            </p>
          )
        )}
        {results.map(({ bot: b, project, key, value, title }) => (
          <button
            key={key}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-accent"
            onClick={() => begin(b.id, project)}
            aria-label={'Resume draft with ' + title}
          >
            <span className="relative shrink-0">
              <BotAvatar id={b.id} name={b.name} className="room-avatar" />
              <Pencil className="absolute -right-1 -bottom-1 size-[17px] rounded-full bg-background p-0.5" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">New chat · {title}</span>
              <span className="block truncate text-sm text-muted-foreground">{value}</span>
            </span>
          </button>
        ))}
        {grouped.map(
          ({ label, items }) =>
            items.length > 0 && (
              <section key={label} aria-label={label}>
                <h3 className="section-label flex items-center gap-1 px-2 pt-1.5 pb-0.5">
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
                        'flex items-center rounded-lg hover:bg-accent',
                        selected && 'bg-accent',
                      )}
                    >
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-center gap-2 rounded-lg py-2 pl-1.5 text-left"
                        onClick={() => {
                          set('')
                          select(room.id)
                        }}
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
                            {unread.has(room.id) && (
                              <span className="unread-dot" aria-label="Unread result" />
                            )}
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
                            {room.project && (
                              <span className="font-medium text-[var(--brand)]">
                                {projectNames[room.project]} ·{' '}
                              </span>
                            )}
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
      <footer>
        <button type="button" className="rail-link" onClick={() => open('settings')}>
          <Settings aria-hidden /> Settings
        </button>
      </footer>
    </aside>
  )
}

// Related views share one destination in the sidebar.
export function SectionLinks({
  section,
  domain,
  navigate,
}: {
  section: Section | 'chat' | 'dashboard'
  domain: Domain | undefined
  navigate: (section: Section) => void
}) {
  if (domain === 'automations' || section === 'workflows' || section === 'schedules')
    return (
      <nav className="section-links" aria-label="Automations">
        <a href={domainPath('automations')} aria-current={domain ? 'page' : undefined}>
          Overview
        </a>
        <button aria-pressed={section === 'workflows'} onClick={() => navigate('workflows')}>
          Workflows
        </button>
        <button aria-pressed={section === 'schedules'} onClick={() => navigate('schedules')}>
          Schedules
        </button>
      </nav>
    )
  if (domain === 'tools' || section === 'tools')
    return (
      <nav className="section-links" aria-label="Tools">
        <button aria-pressed={section === 'tools'} onClick={() => navigate('tools')}>
          Directory
        </button>
        <a href={domainPath('tools')} aria-current={domain ? 'page' : undefined}>
          Connections
        </a>
      </nav>
    )
  if (domain === 'activity' || section === 'timeline')
    return (
      <nav className="section-links" aria-label="Timeline">
        <button aria-pressed={section === 'timeline'} onClick={() => navigate('timeline')}>
          Runs
        </button>
        <a href={domainPath('activity')} aria-current={domain ? 'page' : undefined}>
          Event log
        </a>
      </nav>
    )
  return null
}
