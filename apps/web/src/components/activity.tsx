import { Layers, type LucideIcon } from 'lucide-react'
import type { Receipt } from '../../contract.ts'
import { DayDivider, LocalTime } from './message-parts.tsx'

export function ActivitySidebar({
  title,
  label,
  all,
  icon: Icon,
  choices,
  selected,
  onChoose,
}: {
  title: string
  label: string
  all: string
  icon: LucideIcon
  choices: string[] | undefined
  selected: string | undefined
  onChoose: (value?: string) => void
}) {
  return (
    <aside className="source-sidebar" aria-label={label}>
      <h2>{title}</h2>
      <button className="room" aria-current={!selected || undefined} onClick={() => onChoose()}>
        <span className="room-icon">
          <Layers size={16} />
        </span>
        <span className="room-title room-body">
          <strong>{all}</strong>
        </span>
      </button>
      {choices?.map((name) => (
        <button
          className="room"
          title={name}
          key={name}
          aria-current={selected?.toLowerCase() === name.toLowerCase() || undefined}
          onClick={() => onChoose(name)}
        >
          <span className="room-icon">
            <Icon size={16} />
          </span>
          <span className="room-title room-body">
            <strong>{name}</strong>
          </span>
        </button>
      ))}
    </aside>
  )
}

export function ActivityTimeline({
  rows,
  now,
  onSelect,
  describe,
}: {
  rows: Receipt[]
  now: number
  onSelect: (message: Receipt) => void
  describe: (row: Receipt) => {
    icon: LucideIcon
    title: string
    badge: string
    action: string | undefined
    context: (string | undefined | null)[]
  }
}) {
  return (
    <ul className="activity-timeline">
      {rows.map((row, index) => {
        const previous = rows[index - 1]
        const at = row.occurredAt ?? row.receivedAt
        const { icon: Icon, title, badge, action, context } = describe(row)
        return (
          <li key={row.seq}>
            <DayDivider at={at} previous={previous?.occurredAt ?? previous?.receivedAt} now={now} />
            <button
              className="message-row activity-row"
              data-kind={row.kind}
              data-action={action}
              onClick={() => onSelect(row)}
            >
              <Icon size={17} />
              <span className="min-w-0">
                <span className="activity-heading">
                  <strong className="truncate">{title}</strong>
                  <span className="activity-action">{badge}</span>
                </span>
                <span className="activity-context">{context.filter(Boolean).join(' · ')}</span>
              </span>
              <LocalTime at={at} />
            </button>
          </li>
        )
      })}
    </ul>
  )
}
