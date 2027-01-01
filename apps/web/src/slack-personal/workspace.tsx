import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  ChevronDown,
  ChevronRight,
  Hash,
  History,
  Inbox,
  LockKeyhole,
  RefreshCw,
  Search,
  Users,
  X,
} from 'lucide-react'
import type { SlackRoom } from '@piteser/slack/personal'
import { Avatar } from '../components/message-parts.tsx'
import { PageTitle } from '../components/page-title.tsx'
import { Button } from '../components/ui/button.tsx'
import { Panel } from '../components/ui/controls.tsx'
import { useSidebar } from '../components/ui/sidebar.tsx'
import { useSlackPages, useSlackStatus, type ReplyAccount } from './api.ts'
import { SlackSetup } from './connection.tsx'
import { Messages } from './messages.tsx'
import { SavedHistory } from './saved.tsx'

const sections = [
  ['dm', 'Direct messages'],
  ['group', 'Group DMs'],
  ['private', 'Private channels'],
  ['public', 'Public channels'],
  ['archived', 'Archived'],
] as const

export function SlackPersonal() {
  const connection = useSlackStatus()
  const [version, refresh] = useState(0)
  const [saved, setSaved] = useState(false)
  if (connection.isError || connection.data?.status !== 'ready')
    return <SlackSetup connection={connection} />
  const { account, archive } = connection.data
  if (saved && archive)
    return (
      <SavedHistory
        key={account.id}
        account={account}
        status={archive}
        live={() => setSaved(false)}
      />
    )
  return (
    <Browser
      key={account.id + ':' + version}
      account={account}
      history={archive && (() => setSaved(true))}
      refresh={() => {
        void connection.refetch()
        refresh((n) => n + 1)
      }}
    />
  )
}

function Browser({
  account,
  refresh,
  history,
}: {
  account: ReplyAccount
  refresh: () => void
  history: (() => void) | undefined
}) {
  const { isMobile } = useSidebar()
  const cache = useQueryClient()
  const [picker, setPicker] = useState(false)
  const [current, setCurrent] = useState<string>()
  const [search, setSearch] = useState('')
  const list = useSlackPages<SlackRoom>(account, { read: 'rooms' })
  const people = useSlackPages<{ id: string; name: string }>(account, { read: 'people' })
  const names: Record<string, string> = Object.fromEntries(people.items.map((p) => [p.id, p.name]))
  names[account.ownerId] = 'You'
  const rooms = [...new Map(list.items.map((room) => [room.id, room])).values()].map((room) => {
    const direct = room.type === 'dm'
    const name = direct ? (names[room.name] ?? room.name) : room.name
    names[room.id] = name
    return { ...room, name }
  })
  const selected = rooms.find((room) => room.id === current)
  function reload() {
    if (!selected) return refresh()
    // Return to the newest page without losing the selected conversation
    // or repeating requests for all previously loaded history.
    void cache.resetQueries({
      queryKey: ['slack-personal', account.id, { read: 'messages', channel: selected.id }],
    })
  }
  const query = search.trim().toLowerCase()
  const choose = (id?: string) => {
    setCurrent(id)
    setPicker(false)
  }
  const visible = rooms.filter((room) => (room.name + ' ' + room.id).toLowerCase().includes(query))
  const directory = (
    <aside className="source-sidebar slack-sidebar" aria-label="Slack Personal conversations">
      <h2 className="truncate" dir="auto">
        {account.workspace}
      </h2>
      <div className="px-3 py-2">
        <label className="search">
          <Search size={14} />
          <input
            type="search"
            aria-label="Find a conversation"
            placeholder="Find a conversation"
            autoComplete="off"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button aria-label="Clear conversation search" onClick={() => setSearch('')}>
              <X size={14} />
            </button>
          )}
        </label>
      </div>
      <button
        className="all-chats"
        aria-current={!selected ? 'true' : undefined}
        onClick={() => choose()}
      >
        <Inbox size={16} /> All messages
      </button>
      {sections.map(([type, title]) => {
        const matching = visible.filter((room) => (room.archived ? 'archived' : room.type) === type)
        if (!matching.length) return null
        return (
          <details className="source-section" key={type} open={type !== 'archived' || !!query}>
            <summary>
              <ChevronRight size={13} />
              {title}
            </summary>
            <ul aria-label={title}>
              {matching.map((room) => {
                const Icon =
                  room.type === 'group' ? Users : room.type === 'private' ? LockKeyhole : Hash
                return (
                  <li key={room.id}>
                    <button
                      className="slack-room"
                      title={room.name + ' · ' + room.id}
                      aria-current={room.id === current ? 'true' : undefined}
                      onClick={() => choose(room.id)}
                    >
                      {room.type === 'dm' ? (
                        <Avatar name={room.name} />
                      ) : (
                        <Icon className="shrink-0" size={15} />
                      )}
                      <bdi className="truncate">{room.name}</bdi>
                    </button>
                  </li>
                )
              })}
            </ul>
          </details>
        )
      })}
      {!visible.length && !list.error && (
        <p className="px-4 py-3 text-xs text-muted">
          {list.pending ? 'Loading conversations…' : 'No matching conversations loaded.'}
        </p>
      )}
      <div className="flex flex-col items-start gap-1 p-2">
        {list.more && (
          <Button size="small" disabled={list.pending} onClick={list.more}>
            More conversations
          </Button>
        )}
        {people.more && (
          <Button variant="ghost" size="small" disabled={people.pending} onClick={people.more}>
            Load more names
          </Button>
        )}
        {people.error && (
          <Button size="small" onClick={people.retry}>
            Retry loading names
          </Button>
        )}
      </div>
    </aside>
  )

  return (
    <div className={isMobile ? undefined : 'source-layout'}>
      {!isMobile && directory}
      {isMobile && picker && (
        <Panel title={account.workspace} onClose={() => setPicker(false)}>
          {directory}
        </Panel>
      )}
      <div className="source-main">
        <div className="workspace chat-workspace slack">
          <div className="page-head">
            <PageTitle title="Slack Personal" sample={false} />
            <div className="flex items-center gap-1">
              <span className="hidden items-center gap-1 text-xs text-muted md:flex">
                <LockKeyhole size={13} />
                {account.dmSender ? 'Review before sending' : 'Read-only'}
              </span>
              {history && (
                <Button size="small" onClick={history}>
                  <History size={15} />
                  Saved history
                </Button>
              )}
              <Button
                size="icon"
                title={selected ? 'Refresh messages' : 'Refresh conversations'}
                aria-label={selected ? 'Refresh messages' : 'Refresh conversations'}
                onClick={reload}
              >
                <RefreshCw size={15} />
              </Button>
            </div>
          </div>
          {isMobile && (
            <Button
              className="source-picker"
              size="small"
              aria-haspopup="dialog"
              onClick={() => setPicker(true)}
            >
              <span className="truncate">{selected?.name ?? 'All messages'}</span>
              <ChevronDown size={14} />
            </Button>
          )}
          {list.error && (
            <div className="notice" role="alert">
              {list.error}
              <Button size="small" onClick={list.retry}>
                Try again
              </Button>
            </div>
          )}
          {list.pending && !rooms.length ? (
            <p role="status">Loading conversations…</p>
          ) : rooms.length ? (
            <Messages
              key={current ?? 'all'}
              account={account}
              rooms={rooms}
              selected={selected}
              names={names}
              choose={(room) => choose(room.id)}
              more={list.more}
              pending={list.pending}
            />
          ) : (
            !list.error && (
              <div className="empty-list">
                {list.more ? (
                  <Button onClick={list.more}>More conversations</Button>
                ) : (
                  'No conversations available.'
                )}
              </div>
            )
          )}
        </div>
      </div>
    </div>
  )
}
