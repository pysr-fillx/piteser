import { useState, type ReactNode } from 'react'
import { ChevronRight, MessagesSquare, Reply, Search, X } from 'lucide-react'
import type { SlackMessage, SlackRoom } from '@piteser/slack/personal'
import { Avatar, DayDivider, FileLabel, LocalTime } from '../components/message-parts.tsx'
import { Content } from '../components/message-text.tsx'
import { Button } from '../components/ui/button.tsx'
import { Panel } from '../components/ui/controls.tsx'
import { useRecent, useSlackPages, type ReplyAccount } from './api.ts'
import { DmComposer, canReply } from './dm.tsx'

export type Entry = { message: SlackMessage & { translationKey?: string }; room: SlackRoom }
type Props = {
  account: ReplyAccount
  names: Record<string, string>
  choose: (room: SlackRoom) => void
}
type Directory = {
  rooms: SlackRoom[]
  selected: SlackRoom | undefined
  more: (() => void) | undefined
  pending: boolean
}
type Open = { open: (entry: Entry) => void }
const batch = 4

export function Messages(props: Props & Directory) {
  const [thread, setThread] = useState<Entry>()
  return (
    <section aria-label="Personal messages">
      {props.selected ? (
        <History {...props} room={props.selected} open={setThread} />
      ) : (
        <Recent {...props} open={setThread} />
      )}
      {thread && (
        <Panel title={'Thread · ' + thread.room.name} drawer onClose={() => setThread(undefined)}>
          <History {...props} room={thread.room} thread={thread.message.threadId} />
        </Panel>
      )}
    </section>
  )
}

function Recent({ account, rooms, pending, more, ...props }: Props & Directory & Open) {
  const [size, setSize] = useState(batch)
  const included = rooms.slice(0, size)
  const feeds = useRecent(account, included)
  const rows = feeds.flatMap((feed, i) =>
    feed.isSuccess ? feed.data.items.map((message) => ({ message, room: included[i]! })) : [],
  )
  rows.sort((a, b) => Number(b.message.id) - Number(a.message.id))
  const loading = feeds.some((feed) => feed.isPending)
  const failed = feeds.filter((feed) => feed.isError)
  const remaining = rooms.length > size
  return (
    <List
      {...props}
      account={account}
      rows={rows}
      loading={loading}
      failed={!!failed.length}
      overview
    >
      <div className="flex flex-wrap items-center gap-2 px-1 py-2 text-xs text-muted">
        <span>
          Recent messages from {feeds.filter((feed) => feed.isSuccess).length} of {rooms.length}
          {more && '+'} conversations. Open a conversation for older messages.
        </span>
        {(remaining || more) && (
          <Button
            size="small"
            variant="ghost"
            disabled={pending || loading}
            onClick={() => {
              if (!remaining) more?.()
              setSize(included.length + batch)
            }}
          >
            Include more conversations
          </Button>
        )}
      </div>
      {failed.length > 0 && (
        <div className="notice" role="alert">
          {failed.length} unavailable. {failed[0]?.error?.message}
          <Button size="small" onClick={() => failed.forEach((feed) => void feed.refetch())}>
            Retry
          </Button>
        </div>
      )}
    </List>
  )
}

function History({
  account,
  room,
  thread,
  ...props
}: Props & {
  room: SlackRoom
  thread?: string
  open?: Open['open']
}) {
  const feed = useSlackPages<SlackMessage>(
    account,
    { read: 'messages', channel: room.id, ...(thread && { thread }) },
    true,
  )
  const items = [...new Map(feed.items.map((m) => [m.id, m])).values()]
  return (
    <List
      {...props}
      account={account}
      rows={items.map((message) => ({ room, message }))}
      loading={feed.pending}
      failed={!!feed.error}
      more={feed.more}
      thread={!!thread}
    >
      {!thread && (
        <div className="chat-head">
          <h2 dir="auto">{room.name}</h2>
        </div>
      )}
      {feed.error && (
        <div role="alert" className="notice">
          {feed.error}
          <Button size="small" onClick={feed.retry}>
            Try again
          </Button>
        </div>
      )}
    </List>
  )
}

export function List({
  account,
  names,
  choose,
  rows,
  overview,
  loading,
  failed,
  thread,
  more,
  children,
  open,
  archived,
}: Props & {
  rows: Entry[]
  overview?: boolean
  loading: boolean
  failed: boolean
  thread?: boolean
  more?: (() => void) | undefined
  children?: ReactNode
  open?: Open['open']
  archived?: boolean
}) {
  const [search, setSearch] = useState('')
  const [reply, setReply] = useState<Entry>()
  const [count, setCount] = useState(100)
  const query = search.trim().toLowerCase()
  const author = (m: SlackMessage) => m.senderLabel || names[m.senderId] || m.senderId
  const visible = query
    ? rows.filter(({ room, message: m }) =>
        [m.text, m.senderId, author(m), room.name, ...m.attachments.map((f) => f.name)].some(
          (value) => value?.toLowerCase().includes(query),
        ),
      )
    : rows
  const now = Date.now()
  return (
    <>
      {children}
      {!archived && (
        <div className="log-controls">
          <label className="search">
            <Search size={15} />
            <input
              type="search"
              aria-label="Search loaded messages"
              placeholder="Search loaded messages"
              autoComplete="off"
              maxLength={200}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {search && (
              <button onClick={() => setSearch('')} aria-label="Clear search">
                <X size={15} />
              </button>
            )}
          </label>
        </div>
      )}
      <div className="slack-chat">
        <ul>
          {visible.slice(0, count).map(({ room, message: m }, index) => {
            const name = author(m)
            return (
              <li key={room.id + ':' + m.id}>
                <DayDivider
                  at={m.createdAt}
                  previous={visible[index - 1]?.message.createdAt}
                  now={now}
                />
                <article className="chat-message">
                  <Avatar name={name} />
                  <div className="chat-body">
                    <div className="chat-author flex-wrap">
                      <strong className="truncate" dir="auto">
                        {name}
                      </strong>
                      {overview && (
                        <button
                          className="truncate text-xs text-muted hover:underline"
                          onClick={() => choose(room)}
                        >
                          {room.type === 'dm' || room.type === 'group' ? 'DM · ' : '#'}
                          {room.name}
                        </button>
                      )}
                      <LocalTime at={m.createdAt} />
                      {canReply(account, room, m) && (
                        <button
                          className="ml-auto inline-flex min-h-6 items-center gap-1 rounded px-1 text-xs text-muted hover:bg-panel hover:text-ink"
                          aria-label={'Reply by DM to ' + name}
                          title="Reply by DM"
                          onClick={() => setReply({ room, message: m })}
                        >
                          <Reply size={14} /> Reply
                        </button>
                      )}
                    </div>
                    <div className="chat-copy chat-text" dir="auto">
                      {m.text ? (
                        <Content
                          message={{
                            source: 'slack',
                            text: m.text,
                            seq: m.id,
                            translationKey: m.translationKey,
                          }}
                          sample={names}
                          view="detail"
                        />
                      ) : (
                        !m.attachments.length && (
                          <span className="text-muted">Slack message without text</span>
                        )
                      )}
                      {m.attachments.map((file) => (
                        <FileLabel key={file.ref} file={file} />
                      ))}
                    </div>
                    {open && (m.replies > 0 || m.threadId !== m.id) && (
                      <button className="thread-link" onClick={() => open({ room, message: m })}>
                        <MessagesSquare size={14} />
                        {m.replies
                          ? m.replies === 1
                            ? '1 reply'
                            : m.replies + ' replies'
                          : 'Open thread'}
                        <ChevronRight size={13} />
                      </button>
                    )}
                  </div>
                </article>
              </li>
            )
          })}
        </ul>
        {loading && !rows.length ? (
          <p className="chat-empty" role="status">
            Loading messages…
          </p>
        ) : (
          !visible.length &&
          !failed && (
            <p className="chat-empty">
              {archived
                ? 'No matching messages saved yet.'
                : query
                  ? 'No matches in the loaded messages.'
                  : 'No messages available.'}
            </p>
          )
        )}
        {(more || visible.length > count) && (
          <div className="load-more">
            <Button
              size="small"
              disabled={loading}
              onClick={() => {
                if (visible.length <= count) more?.()
                setCount((n) => n + 100)
              }}
            >
              {visible.length > count
                ? 'Show more'
                : thread
                  ? 'Load more replies'
                  : 'Load older messages'}
            </Button>
          </div>
        )}
      </div>
      {reply && (
        <DmComposer
          account={account}
          entry={reply}
          name={author(reply.message)}
          close={() => setReply(undefined)}
        />
      )}
    </>
  )
}
