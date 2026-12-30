import { FileText, Image, MessageCircle } from 'lucide-react'
import { isPhoto, type Receipt } from '../../contract.ts'
import type { Names } from './message-format.ts'
import { Content } from './message-text.tsx'

export type { Names } from './message-format.ts'

export function senderHandle(message: Receipt) {
  const username = message.profiles?.find((p) => p.id === message.senderId)?.username
  return username && '@' + username
}
export function sender(message: Receipt, sample: Names) {
  if (message.source === 'timer') return 'Timer'
  if (message.senderLabel) return message.senderLabel
  const profile = message.profiles?.find((p) => p.id === message.senderId)
  if (profile?.name) return profile.name
  if (profile?.username) return '@' + profile.username
  return sample?.[message.senderId] ?? (message.senderKind === 'owner' ? 'You' : message.senderId)
}
export function botName(row: Receipt, sample: Names) {
  const bot = row.profiles?.find((p) => p.id === row.accountId)
  if (bot?.username) return '@' + bot.username
  return bot?.name ?? sample?.['bot:' + row.accountId] ?? 'Bot ' + row.accountId
}
export function roomName(row: Receipt, sample: Names) {
  if (row.source === 'telegram') {
    if (row.threadId === 'main') return botName(row, sample)
    return sample?.['topic:' + row.threadId] ?? 'Topic ' + row.threadId
  }
  if (row.kind === 'dm') return sender(row, sample)
  return '#' + (sample?.[row.channelId] ?? row.channelId)
}

// Refresh the sender label at least once every five minutes in a busy chat.
export function continuesSlackGroup(
  message: Receipt,
  previous: Receipt | undefined,
  timestamp: (row: Receipt) => number,
) {
  return (
    message.source === 'slack' &&
    previous?.senderId === message.senderId &&
    previous.senderLabel === message.senderLabel &&
    previous.accountId === message.accountId &&
    previous.channelId === message.channelId &&
    Math.floor(timestamp(previous) / 300_000) === Math.floor(timestamp(message) / 300_000)
  )
}

function initials(name: string) {
  if (name === 'You') return 'Y'
  if (/^[BUW][A-Z0-9]+$/.test(name)) return name.slice(-2)
  const words = name.replace(/^@/, '').trim().split(/\s+/)
  const first = Array.from(words[0]!)
  if (words.length === 1) return first.slice(0, 2).join('').toUpperCase()
  return (first[0]! + Array.from(words.at(-1)!)[0]!).toUpperCase()
}

export function Avatar({ name }: { name: string }) {
  const hue = name.split('').reduce((sum, c, i) => sum + c.charCodeAt(0) * (i + 1), 0) % 6
  return (
    <span aria-hidden="true" className={'avatar hue-' + hue}>
      {initials(name)}
    </span>
  )
}

export function relative(now: number, at: number) {
  const minutes = Math.floor((now - at) / 60000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return minutes + ' min ago'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' hr ago'
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const calendar = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})

export function DayDivider({
  at,
  previous,
  now,
}: {
  at: number
  previous: number | undefined
  now: number
}) {
  const day = new Date(at).toDateString()
  if (previous !== undefined && new Date(previous).toDateString() === day) return null
  // Move by a local calendar day, including on clock-change weekends.
  const date = new Date(now)
  const today = date.toDateString()
  date.setDate(date.getDate() - 1)
  const label =
    day === today ? 'Today' : day === date.toDateString() ? 'Yesterday' : calendar.format(at)
  return <h2 className="date-divider">{label}</h2>
}

export function LocalTime({ at, now }: { at: number; now?: number | undefined }) {
  const date = new Date(at)
  const otherDay = now !== undefined && date.toDateString() !== new Date(now).toDateString()
  return (
    <time dateTime={date.toISOString()} title={date.toLocaleString()}>
      {otherDay
        ? date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
        : clock.format(date)}
    </time>
  )
}

export function TelegramAvatar({ room, sample }: { room: Receipt; sample: Names }) {
  const topic = room.threadId !== 'main'
  const name = roomName(room, sample)
  const initials =
    sample || (!topic && room.profiles?.some((p) => p.id === room.accountId))
      ? Array.from(name.replace(/^@/, ''))[0]?.toUpperCase()
      : (topic ? room.threadId : room.accountId).slice(-2)
  return (
    <span className={topic ? 'telegram-avatar topic' : 'telegram-avatar'} aria-hidden="true">
      {topic && <MessageCircle size={34} fill="currentColor" strokeWidth={0} />}
      <span>{initials}</span>
    </span>
  )
}

export function TelegramPreview({
  message,
  sample,
  now,
  files,
}: {
  message: Receipt
  sample: Names
  now: number | undefined
  files?: Receipt['attachments']
}) {
  const file = (files ?? message.attachments)[0]
  const context = message.threadId !== 'main' ? botName(message, sample) : senderHandle(message)
  const Icon = isPhoto(file?.type, file?.name) ? Image : FileText
  return (
    <>
      <TelegramAvatar room={message} sample={sample} />
      <span className="telegram-body">
        <span className="telegram-name">
          <strong>{roomName(message, sample)}</strong>
          {context && <span>{context}</span>}
          <LocalTime
            at={files ? message.receivedAt : (message.occurredAt ?? message.receivedAt)}
            now={now}
          />
        </span>
        <span className="telegram-snippet">
          {file && (files ? <FilePreview files={files} /> : <Icon size={13} />)}
          <span className="snippet">
            {message.text.trim() ? (
              <Content message={message} sample={sample} />
            ) : (
              !files && (file?.name ?? 'Attached file')
            )}
          </span>
        </span>
      </span>
    </>
  )
}

export function FilePreview({ files }: { files: Receipt['attachments'] }) {
  return (
    <span className="file-count">
      <FileLabel file={files[0]!} />
      {files.length > 1 && <span>+{files.length - 1}</span>}
    </span>
  )
}

export function FileLabel({ file }: { file: Receipt['attachments'][number] }) {
  const photo = isPhoto(file.type, file.name)
  const Icon = photo ? Image : FileText
  return (
    <span className="file-label">
      <Icon size={14} />
      <span>{file.name || (photo ? 'Photo' : 'Document')}</span>
    </span>
  )
}
