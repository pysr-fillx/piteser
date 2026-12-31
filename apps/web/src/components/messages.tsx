import { useState } from 'react'
import type { InboxEntry } from '@piteser/telegram/personal'
import { PrivateSource } from '../personal/work.tsx'
import { EventWork } from '../work/forms.tsx'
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
import { ActivityTimeline } from './activity.tsx'
import { awsFields, awsSummary, describeAws } from './aws.tsx'
import { GitHubDetails, githubSummary, describeGitHub } from './github.tsx'
import { NotionDetails, describeNotion, notionFields } from './notion.tsx'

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
  if (message.source === 'notion') return message.notion?.database ?? 'Page'
  if (message.source === 'aws') return message.accountId + ' · ' + message.channelId
  if (message.source === 'github') return message.channelId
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

function PersonalRow({
  item,
  now,
  open,
}: {
  item: InboxEntry
  now: number
  open: (version: string) => void
}) {
  return (
    <li>
      <button className="message-grid message-row" onClick={() => open(item.accessVersion)}>
        <span className="person">
          <Avatar name={item.sender} />
          <strong dir="auto">{item.sender}</strong>
        </span>
        <span className="preview">
          <span className="snippet">
            <bdi className="font-medium">{item.chat}</bdi> · <bdi>{item.text}</bdi>
          </span>
        </span>
        <span className="row-source">
          <SourceIcon value="personal" />
          Telegram Personal
        </span>
        <time
          dateTime={new Date(item.createdAt).toISOString()}
          title={new Date(item.createdAt).toLocaleString()}
        >
          {relative(now, item.createdAt)}
        </time>
        <ChevronRight className="row-chevron" size={16} />
      </button>
    </li>
  )
}

export function MessageList({
  personal,
  openChat,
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
  personal: InboxEntry[]
  openChat: ((version: string) => void) | undefined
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
  const noun = source === 'slack' || source === 'telegram' ? 'messages' : 'events'
  const empty = {
    all: 'No events yet',
    slack: 'No Slack messages yet',
    telegram: 'No Telegram messages yet',
    aws: 'No AWS activity yet',
    github: 'No GitHub activity yet',
    notion: 'No Notion activity yet',
    timer: 'No completed timers',
    manual: 'No manual events yet',
  }
  if (!rows.length && !personal.length)
    return (
      <div className="empty-list">
        <Inbox size={26} />
        <strong>
          {loading
            ? 'Loading ' + noun + '…'
            : error
              ? noun === 'events'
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
                ? 'Slack, Telegram, GitHub, AWS, Notion, completed timers and manual events will appear here.'
                : source === 'notion'
                  ? 'Share pages or databases with the Notion connection and add their IDs to the listener settings.'
                  : source === 'aws'
                    ? 'Activity from configured AWS profiles and regions will appear here.'
                    : source === 'github'
                      ? 'Activity from repositories configured for the GitHub CLI will appear here.'
                      : source === 'slack'
                        ? 'Direct messages and app mentions will appear here when they arrive.'
                        : 'Private messages to your Telegram bot will appear here when they arrive.'}
            </p>
          )
        )}
      </div>
    )
  if (source === 'github' || source === 'aws' || source === 'notion')
    return (
      <ActivityTimeline
        describe={{ aws: describeAws, github: describeGitHub, notion: describeNotion }[source]}
        rows={rows}
        now={now ?? rows[0]!.receivedAt}
        onSelect={onSelect}
      />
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
  const time = (row: Receipt | InboxEntry) => ('key' in row ? row.createdAt : row.receivedAt)
  const timeline = personal.length ? [...rows, ...personal].sort((a, b) => time(b) - time(a)) : rows
  return (
    <>
      <div aria-hidden="true" className={(combined ? 'message-grid' : 'event-grid') + ' columns'}>
        {combined && <span>Sender</span>}
        <span>Event</span>
        {combined && <span>Source</span>}
        <span>Received</span>
      </div>
      <ul>
        {timeline.map((message) => {
          if ('key' in message)
            return (
              openChat && (
                <PersonalRow
                  key={message.key}
                  item={message}
                  now={now ?? Date.now()}
                  open={openChat}
                />
              )
            )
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
                    {message.source === 'aws' ? (
                      awsSummary(message)
                    ) : message.source === 'github' ? (
                      githubSummary(message)
                    ) : message.source === 'notion' ? (
                      [message.notion?.database, message.notion?.title ?? message.text]
                        .filter(Boolean)
                        .join(' · ')
                    ) : message.text.trim() ? (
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
  if (message.source === 'telegram' && message.accountId === 'personal')
    return <PrivateSource token={message.eventId} onClose={onClose} />
  const name = sender(message, sample)
  const handle = senderHandle(message)
  const local = message.source === 'manual' || message.source === 'timer'
  const aws = message.source === 'aws'
  const github = message.source === 'github'
  const notion = message.source === 'notion'
  const fields = [
    ['Source', viewNames[message.source]],
    ['Received', new Date(message.receivedAt).toLocaleString()],
    [
      message.source === 'timer'
        ? 'Scheduled for'
        : message.source === 'manual'
          ? 'Submitted'
          : notion
            ? 'Last edited'
            : github || aws
              ? 'Occurred'
              : 'Sent',
      message.occurredAt === null ? 'Unknown' : new Date(message.occurredAt).toLocaleString(),
    ],
    ...(aws
      ? awsFields(message)
      : notion
        ? notionFields(message)
        : github
          ? [
              ['Author', message.senderId],
              ['Object ID', message.messageId],
              ['GitHub host', message.accountId],
            ]
          : !local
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
    <Panel
      title={
        aws || github || notion
          ? viewNames[message.source] + ' event'
          : local
            ? 'Event details'
            : 'Message details'
      }
      drawer
      onClose={onClose}
    >
      <div className="sender-line">
        {local || notion ? <SourceIcon value={message.source} /> : <Avatar name={name} />}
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
      {github && <GitHubDetails row={message} sample={!!sample} />}
      {notion && <NotionDetails row={message} sample={!!sample} />}
      <EventWork message={message} sample={sample} onClose={onClose} />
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
