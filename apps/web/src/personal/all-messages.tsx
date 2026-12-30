import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  ListFilter,
  ListChecks,
  MessagesSquare,
  RefreshCw,
  Search,
} from 'lucide-react'
import type { Draft, Message, Room } from '@piteser/telegram/personal'
import { isPhoto, period, periods, type ContentType, type Grouping } from '../../contract.ts'
import { ContentPicker, GroupPicker } from '../components/grouping.tsx'
import { Avatar, DayDivider, FilePreview, LocalTime } from '../components/message-parts.tsx'
import { Button } from '../components/ui/button.tsx'
import { Choice, Panel } from '../components/ui/controls.tsx'
import { personal } from './api.ts'
import { CreateWork } from './work.tsx'

type Approved = Draft['room']
type History = { messages: Message[]; next?: string }
type Entry = { room: Approved; message: Message }
const kinds = [
  { value: 'all', label: 'All chats' },
  { value: 'private', label: 'Direct messages' },
  { value: 'group', label: 'Groups' },
  { value: 'saved', label: 'Saved Messages' },
  { value: 'files', label: 'With files' },
] as const
const ranges = [
  { value: 'all', label: 'All time' } as const,
  ...period.options.map((value) => ({ value, label: periods[value].label })),
]
type Range = (typeof ranges)[number]['value']

// The feed is ephemeral. Each request is bound to the current room grant
// and the private history API, never the journal or a read receipt.
function useHistories(accountId: string, rooms: Room[], activity: string | undefined) {
  const [history, setHistory] = useState(new Map<string, History>())
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const [reload, setReload] = useState(0)
  // Older pages stay in place until the user refreshes.
  const [pausedAt, setPausedAt] = useState<{ activity: string | undefined }>()
  const live = pausedAt ? pausedAt.activity : activity
  const load = useRef<(existing: Map<string, History>) => void>(() => {})
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const allowed = rooms.filter((room): room is Approved => room.approved)
    async function read(existing: Map<string, History>) {
      const pages = new Map(existing)
      const queue = allowed.filter((room) => !existing.has(room.id) || existing.get(room.id)?.next)
      setPending(true)
      setFailed(false)
      async function worker() {
        while (!signal.aborted) {
          const room = queue.shift()
          if (!room) return
          const prior = existing.get(room.id)
          try {
            const result = await personal<History>(
              '/messages',
              {
                accountId,
                roomId: room.id,
                accessVersion: room.accessVersion,
                before: prior?.next,
              },
              signal,
            )
            if (signal.aborted) return
            const merged = new Map(prior?.messages.map((m) => [m.id, m]))
            for (const message of result.messages) merged.set(message.id, message)
            pages.set(room.id, { ...result, messages: [...merged.values()] })
            // Make fast chats usable while slower ones are still loading.
            if (pages.size === 1 || pages.size % 5 === 0) setHistory(new Map(pages))
          } catch {
            if (!signal.aborted) {
              pages.delete(room.id)
              setFailed(true)
            }
          }
        }
      }
      await Promise.all([worker(), worker(), worker()])
      if (!signal.aborted) {
        setHistory(pages)
        setPending(false)
      }
    }
    load.current = (earlier) =>
      void read(earlier).then(() => {
        if (!signal.aborted) setPausedAt({ activity: live })
      })
    void read(new Map())
    return () => controller.abort()
  }, [accountId, rooms, live, reload])
  return {
    history,
    failed,
    pending,
    changed: live !== activity,
    refresh: () => {
      setPausedAt(undefined)
      setReload((n) => n + 1)
    },
    earlier: [...history.values()].some((page) => page.next)
      ? () => load.current(history)
      : undefined,
  }
}

export function AllMessages({
  accountId,
  rooms,
  activity,
  approvedCount,
  select,
}: {
  accountId: string
  rooms: Room[]
  activity: string | undefined
  approvedCount: number
  select: (id: string) => void
}) {
  const { history, failed, pending, refresh, earlier, changed } = useHistories(
    accountId,
    rooms,
    activity,
  )
  const [group, setGroup] = useState<Grouping>('day')
  const [kind, setKind] = useState<(typeof kinds)[number]['value']>('all')
  const [content, setContent] = useState<ContentType>('all')
  const [range, setRange] = useState<Range>('all')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Entry>()
  const now = Date.now()
  const query = search.trim().toLowerCase()
  const rows: Entry[] = []
  const totals = { all: 0, messages: 0, photos: 0, documents: 0 }
  let available = 0
  for (const room of rooms) {
    if (!room.approved) continue
    available++
    if (kind !== 'all' && kind !== 'files' && room.type !== kind) continue
    for (const message of history.get(room.id)?.messages ?? []) {
      const file = message.attachment
      if (kind === 'files' && !file) continue
      if (range !== 'all' && message.createdAt < now - periods[range].minutes * 60000) continue
      if (
        query &&
        ![room.name, message.text, message.sender, file?.name].some((item) =>
          item?.toLowerCase().includes(query),
        )
      )
        continue
      const category = !file ? 'messages' : isPhoto(file.type, file.name) ? 'photos' : 'documents'
      totals.all++
      totals[category]++
      if (group === 'content' && content !== 'all' && category !== content) continue
      rows.push({ room, message })
    }
  }
  rows.sort(
    (a, b) =>
      b.message.createdAt - a.message.createdAt || Number(b.message.id) - Number(a.message.id),
  )
  const seen = new Set<string>()
  const visible =
    group === 'conversation'
      ? rows.filter(({ room }) => {
          if (seen.has(room.id)) return false
          seen.add(room.id)
          return true
        })
      : rows
  const current =
    selected &&
    visible.find(
      (row) => row.room.id === selected.room.id && row.message.id === selected.message.id,
    )
  return (
    <>
      <header className="personal-header">
        <Button size="icon" variant="ghost" aria-label="Back to chats" onClick={() => select('')}>
          <ArrowLeft size={17} />
        </Button>
        <div className="min-w-0 flex-1">
          <h2>All messages</h2>
          <small>
            {approvedCount} <span className="personal-feed-approved">approved </span>
            {approvedCount === 1 ? 'chat' : 'chats'} · No read receipts
          </small>
        </div>
        <Link
          to="/work"
          search={{ view: 'requests' }}
          className="personal-requests"
          aria-label="Work requests"
        >
          <ListChecks size={16} />
          Requests
        </Link>
        <Button
          size="icon"
          variant="ghost"
          disabled={pending}
          aria-label="Refresh messages"
          onClick={refresh}
        >
          <RefreshCw size={15} />
        </Button>
      </header>
      {!approvedCount ? (
        <div className="personal-center">
          <MessagesSquare size={25} />
          <h2>Approve a chat to get started</h2>
          <p>
            Messages from approved chats appear together here. You can choose work triggers and
            agent access for each chat.
          </p>
        </div>
      ) : (
        <div className="personal-feed">
          <div className="workspace chat-workspace slack">
            <div className="feed-toolbar">
              <GroupPicker
                value={group}
                onChange={(next) => {
                  setGroup(next)
                  setContent('all')
                }}
              />
              <div className="log-controls">
                <label className="search">
                  <Search size={17} />
                  <input
                    type="search"
                    value={search}
                    maxLength={200}
                    autoComplete="off"
                    aria-label="Search messages"
                    placeholder="Search messages, people or files"
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </label>
                <Choice
                  label="Message type"
                  value={kind}
                  choices={kinds}
                  icon={<ListFilter size={15} />}
                  onChange={setKind}
                />
                <Choice
                  label="Time range"
                  value={range}
                  choices={ranges}
                  icon={<CalendarDays size={16} />}
                  onChange={setRange}
                />
              </div>
            </div>
            {(failed || available < approvedCount) && (
              <p className="op-hint" role="status">
                Some chats are unavailable. Refresh chats to retry.
              </p>
            )}
            {changed && (
              <Button size="small" variant="ghost" onClick={refresh}>
                New activity · Refresh messages
              </Button>
            )}
            <div className="messages-panel">
              {group === 'content' && (
                <ContentPicker value={content} onChange={setContent} totals={totals} />
              )}
              <ul className="chat-rows">
                {visible.map(({ message, room }, index) => {
                  const previous = visible[index - 1]
                  const continuation =
                    group === 'day' &&
                    previous?.room.id === room.id &&
                    previous.message.sender === message.sender &&
                    previous.message.createdAt - message.createdAt < 300000 &&
                    new Date(previous.message.createdAt).toDateString() ===
                      new Date(message.createdAt).toDateString()
                  return (
                    <li key={room.id + ':' + message.id}>
                      {group === 'day' && (
                        <DayDivider
                          at={message.createdAt}
                          previous={previous?.message.createdAt}
                          now={now}
                        />
                      )}
                      <button
                        className={'message-row' + (continuation ? ' continuation' : '')}
                        onClick={() => {
                          if (group === 'conversation') select(room.id)
                          else setSelected({ room, message })
                        }}
                      >
                        {!continuation && <Avatar name={message.sender} />}
                        <span className="chat-body">
                          <span className={continuation ? 'sr-only' : 'chat-author'}>
                            <strong dir="auto">{message.sender}</strong>
                            <span
                              className={
                                'slack-context ' + (room.type === 'group' ? 'mention' : 'dm')
                              }
                              dir="auto"
                            >
                              {room.type === 'private' && room.name === message.sender
                                ? 'Direct message'
                                : room.name}
                            </span>
                            {!continuation && (
                              <LocalTime
                                at={message.createdAt}
                                now={group === 'day' ? undefined : now}
                              />
                            )}
                          </span>
                          {continuation && <LocalTime at={message.createdAt} />}
                          {message.text.trim() && (
                            <span className="snippet" dir="auto">
                              {message.text}
                            </span>
                          )}
                          {message.attachment && (
                            <FilePreview files={[{ ...message.attachment, ref: message.id }]} />
                          )}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
              {!visible.length && !pending && (
                <p className="empty-list">No matching messages in the loaded history.</p>
              )}
              {pending ? (
                <p className="op-hint" role="status">
                  Loading messages…
                </p>
              ) : (
                earlier && (
                  <div className="load-more">
                    <Button onClick={earlier}>Load earlier messages</Button>
                  </div>
                )
              )}
            </div>
          </div>
        </div>
      )}
      {current && (
        <Panel title={current.room.name} onClose={() => setSelected(undefined)} drawer>
          <div className="personal-agent">
            <p>
              <bdi>{current.message.sender}</bdi> ·{' '}
              {new Date(current.message.createdAt).toLocaleString()}
            </p>
            <div className="personal-preview" dir="auto">
              {current.message.text}
            </div>
            {current.message.attachment && <bdi>{current.message.attachment.name}</bdi>}
            <div className="flex flex-wrap gap-2">
              <CreateWork accountId={accountId} {...current} />
              <Button variant="solid" size="small" onClick={() => select(current.room.id)}>
                Open chat <ArrowRight size={15} />
              </Button>
            </div>
          </div>
        </Panel>
      )}
    </>
  )
}
