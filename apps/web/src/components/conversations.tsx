import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Hash, MessagesSquare } from 'lucide-react'
import type { Receipt, RequestParams } from '../../contract.ts'
import { useEvents } from '../data.ts'
import { RoomList, type RoomListProps } from './chat-list.tsx'
import {
  Avatar,
  botName,
  continuesSlackGroup,
  DayDivider,
  FileLabel,
  LocalTime,
  roomName,
  sender,
  TelegramAvatar,
  type Names,
} from './message-parts.tsx'
import { Content } from './message-text.tsx'
import { Button, cn } from './ui/button.tsx'

type TimelineProps = {
  params: RequestParams
  seconds: number
  sample: Names
  onSelect: (message: Receipt) => void
  clear: () => void
}

export function Conversations({
  rooms,
  now,
  more,
  fetching,
  loadMore,
  room,
  mobile,
  onRoomChange,
  ...props
}: TimelineProps &
  RoomListProps & {
    room: Receipt | null
    mobile: boolean
    onRoomChange: (room: Receipt | null) => void
  }) {
  const [thread, setThread] = useState<string>()
  if (!room) {
    return (
      <div className="conversations">
        <RoomList
          rooms={rooms}
          sample={props.sample}
          selected={null}
          now={now}
          more={more}
          fetching={fetching}
          loadMore={loadMore}
          onChoose={onRoomChange}
        />
      </div>
    )
  }
  const label = roomName(room, props.sample)
  const telegram = room.source === 'telegram'
  return (
    <div className={cn('conversations', telegram ? 'telegram-chat' : 'slack-chat')}>
      <section className="chat" aria-label={thread ? 'Thread in ' + label : label + ' history'}>
        <div className="chat-head">
          {(mobile || thread) && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={thread ? 'Back to conversation' : 'Back to conversations'}
              onClick={() => {
                if (thread) return setThread(undefined)
                onRoomChange(null)
              }}
            >
              <ArrowLeft size={16} />
            </Button>
          )}
          {telegram ? (
            <TelegramAvatar room={room} sample={props.sample} />
          ) : room.kind === 'dm' ? (
            <Avatar name={label} />
          ) : (
            !thread && <Hash size={17} />
          )}
          <div>
            <h2>
              {thread
                ? 'Thread · ' + label
                : !telegram && room.kind !== 'dm'
                  ? label.slice(1)
                  : label}
            </h2>
            {telegram && (
              <p>
                {room.threadId === 'main'
                  ? 'Private chat'
                  : 'Topic in ' + botName(room, props.sample)}
              </p>
            )}
          </div>
        </div>
        <Timeline key={thread ?? ''} {...props} room={room} thread={thread} onThread={setThread} />
      </section>
    </div>
  )
}

function sent(message: Receipt) {
  return message.occurredAt ?? message.receivedAt
}

function Timeline({
  params,
  seconds,
  room,
  thread,
  onThread,
  sample,
  onSelect,
  clear,
}: TimelineProps & {
  room: Receipt
  thread: string | undefined
  onThread: (id: string) => void
}) {
  const feed = useEvents({ ...params, room: room.seq, thread }, seconds)
  const rows = feed.data?.pages.flatMap((page) => page.messages).reverse() ?? []
  const now = feed.data?.pages[0]?.now
  const scroll = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const follow = useRef(true)
  const previous = useRef<number | null>(null)
  const last = rows.at(-1)?.seq
  const first = rows[0]?.seq

  useLayoutEffect(() => {
    const box = scroll.current
    if (!box || feed.isFetchingNextPage) return
    if (previous.current !== null) {
      box.scrollTop = box.scrollHeight - previous.current
      previous.current = null
    } else if (follow.current) box.scrollTop = box.scrollHeight
  }, [first, last, feed.isFetchingNextPage])

  // Translations can expand a message after the timeline has scrolled to the
  // latest reply. Keep following it unless the reader has scrolled back.
  useLayoutEffect(() => {
    const box = scroll.current
    if (!box || !list.current || room.source !== 'slack') return
    const observer = new ResizeObserver(() => {
      if (follow.current && previous.current === null) box.scrollTop = box.scrollHeight
    })
    observer.observe(list.current)
    return () => observer.disconnect()
  }, [room.source])

  return (
    <div
      className="chat-scroll"
      ref={scroll}
      onScroll={(e) => {
        const box = e.currentTarget
        follow.current = box.scrollHeight - box.clientHeight - box.scrollTop < 40
      }}
    >
      {feed.isError && (
        <div className="notice" role="alert">
          Couldn’t read this conversation.
          <Button size="small" onClick={() => void feed.refetch()}>
            Try again
          </Button>
        </div>
      )}
      {feed.isPending && <p className="chat-empty">Loading messages…</p>}
      {!rows.length && feed.isSuccess && (
        <div className="empty-list">
          <strong>No matching messages</strong>
          {(params.q || params.kind !== 'all' || params.range) && (
            <Button size="small" onClick={clear}>
              Clear filters
            </Button>
          )}
        </div>
      )}
      {feed.hasNextPage && (
        <Button
          className="older-messages"
          size="small"
          disabled={feed.isFetching}
          onClick={() => {
            const box = scroll.current!
            previous.current = box.scrollHeight - box.scrollTop
            void feed.fetchNextPage()
          }}
        >
          Load older messages
        </Button>
      )}
      <ul ref={list}>
        {rows.map((message, index) => {
          const name = sender(message, sample)
          const prior = rows[index - 1]
          const at = sent(message)
          const replies = message.replyCount ?? 0
          const slack = message.source === 'slack'
          const continuation = continuesSlackGroup(message, prior, sent)
          return (
            <li key={message.seq}>
              <DayDivider at={at} previous={prior && sent(prior)} now={now ?? at} />
              <article className={cn('chat-message', continuation && 'continuation')}>
                {slack && !continuation && <Avatar name={name} />}
                <div className="chat-body">
                  <button className="chat-text" onClick={() => onSelect(message)}>
                    {slack && !continuation && (
                      <span className="chat-author">
                        <strong>{name}</strong>
                        <LocalTime at={at} />
                      </span>
                    )}
                    {(!slack || continuation) && <span className="sr-only">{name}</span>}
                    {message.text && (
                      <span className="chat-copy">
                        <Content message={message} sample={sample} view="conversation" />
                      </span>
                    )}
                    {message.attachments.map((file, i) => (
                      <FileLabel key={i} file={file} />
                    ))}
                    {(!slack || continuation) && <LocalTime at={at} />}
                  </button>
                  {replies > 0 && (
                    <button className="thread-link" onClick={() => onThread(message.threadId)}>
                      <MessagesSquare size={14} />
                      {replies === 1 ? '1 reply' : replies + ' replies'}
                      <ChevronRight size={13} />
                    </button>
                  )}
                </div>
              </article>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
