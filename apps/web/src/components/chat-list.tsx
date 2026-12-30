import { ChevronRight, Hash, Inbox, MessagesSquare } from 'lucide-react'
import { viewNames, type Receipt } from '../../contract.ts'
import { Avatar, roomName, sender, TelegramPreview, type Names } from './message-parts.tsx'
import { Button, cn } from './ui/button.tsx'

export function roomKey(row: Receipt) {
  return JSON.stringify([
    row.accountId,
    row.channelId,
    row.source === 'telegram' ? row.threadId : null,
  ])
}

export type RoomListProps = {
  rooms: Receipt[]
  now: number
  sample: Names
  more: boolean
  fetching: boolean
  loadMore: () => void
}

type Entries = Pick<RoomListProps, 'rooms' | 'sample'> & {
  selected: Receipt | null
  onChoose: (room: Receipt) => void
}

function SlackSection({
  rooms,
  selected,
  onChoose,
  sample,
  direct,
}: Entries & { direct: boolean }) {
  const list = rooms.filter((room) => (room.kind === 'dm') === direct)
  if (!list.length) return null
  const label = direct ? 'Direct messages' : 'Channels'
  const multiple = new Set(list.map((room) => room.accountId)).size > 1
  return (
    <details open className="slack-section">
      <summary>
        <ChevronRight size={13} />
        {label}
      </summary>
      <ul aria-label={label}>
        {list.map((room) => {
          const key = roomKey(room)
          const name = roomName(room, sample)
          const preview = room.text.trim() || room.attachments[0]?.name || 'Attached file'
          return (
            <li key={key}>
              <button
                className="slack-room"
                aria-current={selected && roomKey(selected) === key ? 'true' : undefined}
                aria-label={multiple ? name + ' · ' + room.accountId : name}
                title={
                  sender(room, sample) +
                  ' · ' +
                  preview.replace(
                    /<@([UW][A-Z0-9]+)>/g,
                    (_, id: string) => '@' + (sample?.[id] ?? id),
                  )
                }
                onClick={() => onChoose(room)}
              >
                {direct ? <Avatar name={name} /> : <Hash size={16} />}
                <span className="truncate">{direct ? name : name.slice(1)}</span>
                {multiple && <small className="truncate">{room.accountId}</small>}
              </button>
            </li>
          )
        })}
      </ul>
    </details>
  )
}

function TelegramChats({ rooms, selected, onChoose, sample, now }: Entries & { now: number }) {
  return (
    <ul aria-label="Chats and topics">
      {rooms.map((room) => {
        const key = roomKey(room)
        return (
          <li key={key}>
            <button
              className="telegram-room"
              aria-current={selected && roomKey(selected) === key ? 'true' : undefined}
              title={roomName(room, sample) + ' · Chat ' + room.channelId}
              onClick={() => onChoose(room)}
            >
              <TelegramPreview message={room} now={now} sample={sample} />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

export function RoomList({ now, more, fetching, loadMore, ...entries }: RoomListProps & Entries) {
  const telegram = entries.rooms[0]?.source === 'telegram'
  return (
    <section className="rooms" aria-label="Conversations">
      {telegram ? (
        <TelegramChats {...entries} now={now} />
      ) : (
        <>
          <SlackSection {...entries} direct={false} />
          <SlackSection {...entries} direct />
        </>
      )}
      {more && (
        <Button className="m-2" size="small" disabled={fetching} onClick={loadMore}>
          More conversations
        </Button>
      )}
    </section>
  )
}

export function ConversationSidebar({
  source,
  selected,
  onChoose,
  error,
  ...props
}: RoomListProps & {
  source: 'slack' | 'telegram'
  selected: Receipt | null
  onChoose: (room: Receipt | null) => void
  error: boolean
}) {
  const telegram = source === 'telegram'
  const Icon = telegram ? MessagesSquare : Inbox
  return (
    <aside
      className={cn('source-sidebar', source + '-sidebar')}
      aria-label={viewNames[source] + ' conversations'}
    >
      <h2>{telegram ? 'Chats & topics' : 'Channels & DMs'}</h2>
      <button
        className="all-chats"
        aria-current={!selected ? 'true' : undefined}
        onClick={() => onChoose(null)}
      >
        <Icon size={16} />
        All {viewNames[source]}
      </button>
      <RoomList {...props} selected={selected} onChoose={onChoose} />
      {!props.rooms.length && (
        <p className="px-4 py-3 text-xs text-muted">
          {error
            ? 'Couldn’t load conversations.'
            : props.fetching
              ? 'Loading conversations…'
              : 'No conversations yet.'}
        </p>
      )}
    </aside>
  )
}
