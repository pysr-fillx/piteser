import { useState } from 'react'
import {
  AtSign,
  Check,
  ChevronRight,
  Copy,
  FileText,
  Inbox,
  MessageSquare,
  Paperclip,
} from 'lucide-react'
import {
  isPhoto,
  viewNames,
  type ContentType,
  type Grouping,
  type View,
  type Receipt,
} from '../../contract.ts'
import { SourceIcon } from './workspace-sidebar.tsx'
import { Content } from './message-text.tsx'
import { Button, cn } from './ui/button.tsx'
import { Panel } from './ui/controls.tsx'

import {
  Avatar,
  continuesSlackGroup,
  DayDivider,
  FilePreview,
  LocalTime,
  relative,
  roomName,
  sender,
  senderHandle,
  TelegramPreview,
  type Names,
} from './message-parts.tsx'

function channel(message: Receipt, sample: Names) {
  if (message.source === 'manual' || message.source === 'timer') return 'Local event'
  if (message.source === 'telegram') return roomName(message, sample)
  if (message.kind === 'dm') return 'Direct message'
  return '#' + (sample?.[message.channelId] ?? message.channelId)
}

function Kind({ message }: { message: Receipt }) {
  return message.kind === 'dm' ? (
    <span className="badge dm">
      <MessageSquare />
      Direct message
    </span>
  ) : (
    <span className="badge mention">
      <AtSign />
      Mention
    </span>
  )
}

export function MessageList({
  source,
  group,
  content,
  rows,
  now,
  sample,
  onSelect,
  loading,
  error,
  filtered,
  clear,
}: {
  source: View
  group: Grouping | undefined
  content: ContentType | undefined
  rows: Receipt[]
  now: number | undefined
  sample: Names
  onSelect: (message: Receipt) => void
  loading: boolean
  error: boolean
  filtered: boolean
  clear: () => void
}) {
  const local = source === 'manual' || source === 'timer'
  const combined = source === 'all'
  const noun = local || combined ? 'events' : 'messages'
  const empty = {
    all: 'No events yet',
    slack: 'No Slack messages yet',
    telegram: 'No Telegram messages yet',
    timer: 'No completed timers',
    manual: 'No manual events yet',
  }
  if (!rows.length)
    return (
      <div className="empty-list">
        <Inbox size={26} />
        <strong>
          {loading
            ? 'Loading ' + noun + '…'
            : error
              ? local || combined
                ? 'Events unavailable'
                : 'Messages unavailable'
              : filtered
                ? 'No matching ' + noun
                : empty[source]}
        </strong>
        {filtered ? (
          <Button size="small" onClick={clear}>
            Clear filters
          </Button>
        ) : (
          !error &&
          !loading &&
          !local && (
            <p>
              {combined
                ? 'Slack and Telegram messages, completed timers and manual events will appear here.'
                : source === 'slack'
                  ? 'Direct messages and app mentions will appear here when they arrive.'
                  : 'Private messages to your Telegram bot will appear here when they arrive.'}
            </p>
          )
        )}
      </div>
    )
  if (source === 'slack' || source === 'telegram') {
    return (
      <ul className="chat-rows">
        {rows.map((message, index) => {
          const date = group === 'day' ? undefined : now
          const files =
            content === 'photos' || content === 'documents'
              ? message.attachments.filter(
                  (file) => isPhoto(file.type, file.name) === (content === 'photos'),
                )
              : message.attachments
          const name = sender(message, sample)
          const continuation =
            group === 'day' &&
            continuesSlackGroup(message, rows[index - 1], (row) => row.receivedAt)
          return (
            <li key={message.seq}>
              {group === 'day' && (
                <DayDivider
                  at={message.receivedAt}
                  previous={rows[index - 1]?.receivedAt}
                  now={now ?? message.receivedAt}
                />
              )}
              <button
                className={cn('message-row', continuation && 'continuation')}
                data-kind={message.kind}
                onClick={() => onSelect(message)}
              >
                {source === 'telegram' ? (
                  <TelegramPreview message={message} sample={sample} now={date} files={files} />
                ) : (
                  <>
                    {!continuation && <Avatar name={name} />}
                    <span className="chat-body">
                      <span className={continuation ? 'sr-only' : 'chat-author'}>
                        <strong>{name}</strong>
                        <span className={'slack-context ' + message.kind}>
                          {channel(message, sample)}
                        </span>
                        {!continuation && <LocalTime at={message.receivedAt} now={date} />}
                      </span>
                      {continuation && <LocalTime at={message.receivedAt} />}
                      {message.text.trim() && (
                        <span className="snippet">
                          <Content message={message} sample={sample} />
                        </span>
                      )}
                      {files.length > 0 && <FilePreview files={files} />}
                    </span>
                  </>
                )}
              </button>
            </li>
          )
        })}
      </ul>
    )
  }
  return (
    <>
      <div aria-hidden="true" className={(combined ? 'message-grid' : 'event-grid') + ' columns'}>
        {combined && <span>Sender</span>}
        <span>Event</span>
        {combined && <span>Source</span>}
        <span>Received</span>
      </div>
      <ul>
        {rows.map((message) => {
          const name = sender(message, sample)
          const files = message.attachments
          return (
            <li key={message.seq}>
              <button
                className={(combined ? 'message-grid' : 'event-grid') + ' message-row'}
                onClick={() => onSelect(message)}
              >
                {combined && (
                  <span className="person">
                    {message.source === 'timer' ? (
                      <span className="avatar hue-0">T</span>
                    ) : (
                      <Avatar name={name} />
                    )}
                    <strong>{name}</strong>
                  </span>
                )}
                <span className="preview">
                  {local && <SourceIcon value={source} />}
                  <span className="snippet">
                    {message.text.trim() ? (
                      <Content message={message} sample={sample} />
                    ) : (
                      (files[0]?.name ?? 'Attached file')
                    )}
                  </span>
                  {files.length > 0 && (
                    <span className="file-count">
                      <Paperclip size={13} />
                      {files.length}
                    </span>
                  )}
                </span>
                {combined && (
                  <span className="row-source">
                    <SourceIcon value={message.source} />
                    {viewNames[message.source]}
                  </span>
                )}
                <time
                  dateTime={new Date(message.receivedAt).toISOString()}
                  title={new Date(message.receivedAt).toLocaleString()}
                >
                  {relative(now ?? message.receivedAt, message.receivedAt)}
                </time>
                <ChevronRight className="row-chevron" size={16} />
              </button>
            </li>
          )
        })}
      </ul>
    </>
  )
}

export function Detail({
  message,
  sample,
  onClose,
}: {
  message: Receipt
  sample: Names
  onClose: () => void
}) {
  const [copy, setCopy] = useState('Copy text')
  const name = sender(message, sample)
  const handle = senderHandle(message)
  const local = message.source === 'manual' || message.source === 'timer'
  const fields = [
    ['Source', viewNames[message.source]],
    ['Received', new Date(message.receivedAt).toLocaleString()],
    [
      message.source === 'timer'
        ? 'Scheduled for'
        : message.source === 'manual'
          ? 'Submitted'
          : 'Sent',
      message.occurredAt === null ? 'Unknown' : new Date(message.occurredAt).toLocaleString(),
    ],
    ...(!local
      ? [
          ['Sender', message.senderId],
          [message.source === 'telegram' ? 'Chat' : 'Channel', message.channelId],
          [message.source === 'telegram' ? 'Topic' : 'Thread', message.threadId],
          ['Message ID', message.messageId],
          [message.source === 'slack' ? 'Workspace / app' : 'Bot ID', message.accountId],
        ]
      : []),
    ['Event ID', message.eventId],
  ]
  async function copyText() {
    try {
      await navigator.clipboard.writeText(message.text)
      setCopy('Copied')
    } catch {
      setCopy('Copy unavailable')
    }
  }
  return (
    <Panel title={local ? 'Event details' : 'Message details'} drawer onClose={onClose}>
      <div className="sender-line">
        {local ? <SourceIcon value={message.source} /> : <Avatar name={name} />}
        <div>
          <strong>{name}</strong>
          {handle && handle !== name && <span className="sender-handle"> {handle}</span>}
          <p>{channel(message, sample)}</p>
        </div>
        {message.kind === 'mention' && <Kind message={message} />}
      </div>
      {message.text && (
        <div className="full-message">
          <Content message={message} sample={sample} view="detail" />
          <Button
            size="small"
            onClick={() => {
              void copyText()
            }}
          >
            {copy === 'Copied' ? <Check size={14} /> : <Copy size={14} />}
            {copy}
          </Button>
        </div>
      )}
      {message.attachments.length > 0 && (
        <>
          <h3>Files</h3>
          {message.attachments.map((file, i) => (
            <div className="attachment" key={i}>
              <FileText size={19} />
              <div>
                <strong>{file.name ?? 'Unnamed file'}</strong>
                <p>
                  {[
                    file.type,
                    file.size === undefined ? undefined : file.size.toLocaleString() + ' bytes',
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'Metadata unavailable'}
                </p>
              </div>
            </div>
          ))}
        </>
      )}
      <h3>Ingestion details</h3>
      <dl>
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  )
}
