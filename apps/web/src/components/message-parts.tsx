import { FileText, Image, MessageCircle } from 'lucide-react'
import { isPhoto, type Receipt, type Snapshot } from '../../contract.ts'

export type Names = Snapshot['sample'] | undefined
export function sender(message: Receipt, sample: Names) {
  if (message.source === 'timer') return 'Timer'
  return sample?.[message.senderId] ?? (message.senderKind === 'owner' ? 'You' : message.senderId)
}
export function botName(row: Receipt, sample: Names) {
  return sample?.['bot:' + row.accountId] ?? 'Bot ' + row.accountId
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
    previous.accountId === message.accountId &&
    previous.channelId === message.channelId &&
    Math.floor(timestamp(previous) / 300_000) === Math.floor(timestamp(message) / 300_000)
  )
}

export function Avatar({ name }: { name: string }) {
  const parts = name.split(' ')
  const initials =
    parts.length > 1 ? name[0]! + parts.at(-1)![0]! : name === 'You' ? 'Y' : name.slice(-2)
  const hue = name.split('').reduce((sum, c, i) => sum + c.charCodeAt(0) * (i + 1), 0) % 6
  return (
    <span aria-hidden="true" className={'avatar hue-' + hue}>
      {initials}
    </span>
  )
}

export function Content({ message, sample }: { message: Receipt; sample: Names }) {
  const { text } = message
  if (message.source !== 'slack') return text
  // Render Slack references as text. Provider markup never becomes HTML or a remote resource.
  return text.split(/(<@[UW][A-Z0-9]+>)/g).map((part, i) => {
    if (/^<@[UW][A-Z0-9]+>$/.test(part)) {
      const id = part.slice(2, -1)
      return (
        <span key={i} className="tag">
          @{sample?.[id] ?? id}
        </span>
      )
    }
    return part.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  })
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
  const initials = sample ? name[0] : (topic ? room.threadId : room.accountId).slice(-2)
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
  const topic = message.threadId !== 'main'
  const Icon = isPhoto(file?.type, file?.name) ? Image : FileText
  return (
    <>
      <TelegramAvatar room={message} sample={sample} />
      <span className="telegram-body">
        <span className="telegram-name">
          <strong>{roomName(message, sample)}</strong>
          {topic && <span>{botName(message, sample)}</span>}
          <LocalTime
            at={files ? message.receivedAt : (message.occurredAt ?? message.receivedAt)}
            now={now}
          />
        </span>
        <span className="telegram-snippet">
          {file && (files ? <FilePreview files={files} /> : <Icon size={13} />)}
          <span className="snippet">
            {message.text.trim() || (!files && (file?.name ?? 'Attached file'))}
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
