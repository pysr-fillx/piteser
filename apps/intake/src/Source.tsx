import type { Arrival, IntakeRef, IntakeSource } from '@piteser/core/operations/intake'
import { Badge, SourceIcon } from '@piteser/dashboard'
import { cn } from '@piteser/ui'
import {
  CalendarClock,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  Clock3,
  CornerDownRight,
  Mail,
  MessageCircle,
  MessageSquarePlus,
  SquareTerminal,
  TriangleAlert,
} from 'lucide-react'

export const sources = {
  slack: {
    name: 'Slack',
    background: 'bg-violet-500/10',
    bar: 'bg-violet-500',
  },
  telegram: {
    name: 'Telegram',
    background: 'bg-sky-500/10',
    bar: 'bg-sky-500',
  },
  web: {
    name: 'Web',
    background: 'bg-primary/10',
    bar: 'bg-primary',
  },
  schedule: {
    name: 'Schedules',
    background: 'bg-amber-500/10',
    bar: 'bg-amber-500',
  },
}

export const roles = {
  root: 'Thread starter',
  reply: 'Thread reply',
  dm: 'Direct message',
  command: 'Task command',
  chat: 'Private chat',
  check: 'Schedule check',
}

export const roleIcons = {
  root: MessageSquarePlus,
  reply: CornerDownRight,
  dm: Mail,
  command: SquareTerminal,
  chat: MessageCircle,
  check: CalendarClock,
}

function statusStyle(status: string) {
  switch (status) {
    case 'failed':
    case 'unavailable':
      return { icon: TriangleAlert, tone: 'danger' } as const
    case 'unknown':
      return { icon: TriangleAlert, tone: 'warning' } as const
    case 'pending':
      return { icon: Clock3, tone: 'warning' } as const
    case 'sent':
    case 'accepted':
    case 'completed':
    case 'prepared':
      return { icon: CircleCheck, tone: 'success' } as const
    case 'sending':
    case 'started':
    case 'classifying':
    case 'running':
      return { icon: CircleDashed, tone: 'info' } as const
    default:
      return { icon: CircleSlash, tone: 'neutral' } as const
  }
}

export function ArrivalStatus({ status }: { status: Arrival['status'] }) {
  const { icon: Icon, tone } = statusStyle(status)
  return (
    <Badge tone={tone} className="gap-1 px-1.5 py-0.5 text-[11px] capitalize">
      <Icon className="size-3" aria-hidden />
      {status}
    </Badge>
  )
}

export function SourceMark({ source }: { source: IntakeSource }) {
  const { background, name } = sources[source]
  return (
    <span
      aria-hidden
      title={name}
      className={cn('grid size-7 shrink-0 place-items-center rounded-lg', background)}
    >
      <SourceIcon source={source} className="size-4" />
    </span>
  )
}

export function sameArrival(a: IntakeRef, b?: IntakeRef) {
  return b?.kind === a.kind && b.id === a.id && a.entry === b.entry
}

export function refKey(ref: IntakeRef) {
  return JSON.stringify([ref.kind, ref.id, ref.entry])
}

const short = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})
const full = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long' })

export function Time({ at, detailed = false }: { at: Arrival['at']; detailed?: boolean }) {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return <span>Time unknown</span>
  return (
    <time className="tabular-nums" dateTime={date.toISOString()} title={full.format(date)}>
      {(detailed ? full : short).format(date)}
    </time>
  )
}
