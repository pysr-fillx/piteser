import { BookMarked, ChevronRight, Cloud, Layers, type LucideIcon } from 'lucide-react'
import type { Receipt } from '../../contract.ts'
import { DayDivider, LocalTime } from './message-parts.tsx'

function byOrganization(repositories: string[]) {
  const groups = new Map<string, { owner: string; repos: string[] }>()
  for (const name of repositories) {
    const owner = name.slice(0, name.indexOf('/'))
    const key = owner.toLowerCase()
    const group = groups.get(key)
    if (group) group.repos.push(name)
    else groups.set(key, { owner, repos: [name] })
  }
  return groups
}

export function ActivitySidebar({
  source,
  choices = [],
  selected,
  onChoose,
}: {
  source: 'github' | 'aws'
  choices: string[] | undefined
  selected: string | undefined
  onChoose: (value?: string) => void
}) {
  const github = source === 'github'
  const Icon = github ? BookMarked : Cloud
  const choice = (name: string) => (
    <button
      className="room"
      title={name}
      key={name}
      aria-label={name}
      aria-current={selected?.toLowerCase() === name.toLowerCase() || undefined}
      onClick={() => onChoose(name)}
    >
      <span className="room-icon">
        <Icon size={16} />
      </span>
      <span className="room-title room-body">
        <strong>{github ? name.slice(name.indexOf('/') + 1) : name}</strong>
      </span>
    </button>
  )
  return (
    <aside
      className="source-sidebar"
      aria-label={github ? 'GitHub repositories' : 'AWS accounts and regions'}
    >
      <h2>{github ? 'Repositories' : 'Accounts & regions'}</h2>
      <button className="room" aria-current={!selected || undefined} onClick={() => onChoose()}>
        <span className="room-icon">
          <Layers size={16} />
        </span>
        <span className="room-title room-body">
          <strong>{github ? 'All repositories' : 'All accounts'}</strong>
        </span>
      </button>
      {github
        ? Array.from(byOrganization(choices), ([key, { owner, repos }]) => (
            <details key={key} open className="source-section">
              <summary>
                <ChevronRight size={13} className="shrink-0" />
                <span className="truncate" title={owner}>
                  {owner}
                </span>
                <span className="ml-auto tabular-nums">{repos.length}</span>
              </summary>
              <ul aria-label={owner}>
                {repos.map((name) => (
                  <li key={name}>{choice(name)}</li>
                ))}
              </ul>
            </details>
          ))
        : choices.map(choice)}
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
