import type { RequestStatus } from '@piteser/core/request'
import {
  CircleCheck,
  CircleDashed,
  CircleDot,
  CirclePause,
  CircleMinus,
  CircleX,
} from 'lucide-react'
import type { WorkStatus } from '@piteser/core/work'
import type { WorkFilter, WorkRow } from '../../work-contract.ts'
import type { Receipt } from '../../contract.ts'
import { slackTitle, telegramParts, plain, type Names } from '../components/message-format.ts'

export const stamp = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })

export function excerpt(event: Receipt, sample: Names) {
  const text =
    event.source === 'slack'
      ? slackTitle(event, sample)
      : event.source === 'telegram'
        ? telegramParts(event).map(plain).join('')
        : event.text
  return text.trim() || event.attachments[0]?.name || ''
}

export const labels: Record<WorkFilter, string> = {
  all: 'All work',
  open: 'Open',
  active: 'In progress',
  waiting: 'Waiting',
  completed: 'Completed',
  cancelled: 'Cancelled',
  followup: 'Follow-up',
}
export function StatusIcon({ status }: { status: WorkStatus }) {
  const Icon = {
    open: CircleDashed,
    active: CircleDot,
    waiting: CirclePause,
    completed: CircleCheck,
    cancelled: CircleX,
  }[status]
  return (
    <span className={'work-status-icon ' + status} title={labels[status]} aria-hidden="true">
      <Icon size={14} />
    </span>
  )
}
export function Status({ status }: { status: WorkStatus }) {
  return (
    <span className="work-status">
      <StatusIcon status={status} />
      {labels[status]}
    </span>
  )
}
export function Priority({ value }: { value: WorkRow['priority'] }) {
  const n = { urgent: 4, high: 3, normal: 2, low: 1 }[value]
  return (
    <span
      className={'work-priority ' + value}
      aria-label={value + ' priority'}
      title={value + ' priority'}
    >
      {[1, 2, 3, 4].map((i) => (
        <i key={i} style={{ height: 2 + i * 2.5, opacity: i <= n ? 1 : 0.2 }} />
      ))}
    </span>
  )
}

export const requestLabels = {
  all: 'All requests',
  unassigned: 'Unassigned',
  proposed: 'Proposed',
  accepted: 'Accepted',
  fulfilled: 'Fulfilled',
  declined: 'Declined',
  withdrawn: 'Withdrawn',
}
export function RequestIcon({ status }: { status: RequestStatus }) {
  const Icon = {
    proposed: CircleDashed,
    accepted: CircleDot,
    fulfilled: CircleCheck,
    declined: CircleX,
    withdrawn: CircleMinus,
  }[status]
  return (
    <span className={'work-status-icon ' + status} title={requestLabels[status]} aria-hidden="true">
      <Icon size={14} />
    </span>
  )
}
