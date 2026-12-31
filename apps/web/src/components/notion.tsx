import { ExternalLink, FileText, Layers, TableProperties } from 'lucide-react'
import { z } from 'zod'
import { notionKind, type NotionKind } from '@piteser/core/notion'
import type { Receipt, Snapshot } from '../../contract.ts'
import { relative } from './message-parts.tsx'

const types = {
  notion_page: { label: 'Notion pages', badge: 'Page', icon: FileText },
  notion_item: { label: 'Database entries', badge: 'Database entry', icon: TableProperties },
}
export const notionFilters = notionKind.options.map((value) => ({
  value,
  label: types[value].label,
}))

export function describeNotion(row: Receipt) {
  const { icon, badge } = types[row.kind as NotionKind]
  const { title, database, dataSource } = row.notion ?? {}
  const excerpt = row.text.slice((title ?? '').length, (title ?? '').length + 180).trim()
  return {
    icon,
    title: title || row.text,
    action: undefined,
    badge,
    context: [
      database,
      dataSource !== database ? dataSource : undefined,
      excerpt || 'No body text',
    ],
  }
}

export function NotionSidebar({
  targets = [],
  selected,
  now,
  onChoose,
}: {
  targets: Snapshot['notionTargets']
  selected: string | undefined
  now: number
  onChoose: (id?: string) => void
}) {
  return (
    <aside className="source-sidebar" aria-label="Notion pages and databases">
      <h2>Pages &amp; databases</h2>
      <button className="room" aria-current={!selected || undefined} onClick={() => onChoose()}>
        <span className="room-icon">
          <Layers size={16} />
        </span>
        <span className="room-title room-body">
          <strong>All Notion</strong>
        </span>
      </button>
      {(['page', 'database'] as const).map((type) => {
        const group = targets.filter((target) => target.type === type)
        if (!group.length) return null
        const Icon = type === 'page' ? FileText : TableProperties
        const heading = type === 'page' ? 'Pages' : 'Databases'
        return (
          <section key={type} aria-label={heading}>
            <h3>{heading}</h3>
            {group.map(({ id, name, checked, status }) => (
              <button
                key={id}
                className="room"
                title={name + ' · ' + id}
                aria-label={name}
                aria-current={id === selected || undefined}
                onClick={() => onChoose(id)}
              >
                <span className="room-icon">
                  <Icon size={16} />
                </span>
                <span className="room-body">
                  <span className="room-title">
                    <strong>{name}</strong>
                  </span>
                  <span className="room-preview">
                    {status === 'denied'
                      ? 'No access'
                      : status === 'failed'
                        ? 'Sync failed'
                        : 'Checked'}
                    {' · '}
                    {relative(now, checked)}
                  </span>
                </span>
              </button>
            ))}
          </section>
        )
      })}
    </aside>
  )
}

export function NotionDetails({ row, sample }: { row: Receipt; sample: boolean }) {
  const page = z.guid().safeParse(row.messageId)
  return (
    <>
      {row.notion?.truncated && (
        <p className="op-hint my-2">This snapshot is shortened. Open the page to read the rest.</p>
      )}
      {!sample && page.success && (
        <a
          className="mt-3 inline-flex items-center gap-1 text-sm text-accent hover:underline"
          href={'https://app.notion.com/p/' + page.data.replaceAll('-', '')}
          rel="noreferrer"
          target="_blank"
        >
          Open in Notion <ExternalLink size={13} />
        </a>
      )}
    </>
  )
}

export function notionFields(row: Receipt) {
  return [
    ['Database', row.notion?.database],
    ['Data source', row.notion?.dataSource],
    ['Page ID', row.messageId],
    ['Editor ID', row.senderId],
    ['Connection ID', row.accountId],
  ].filter(([, value]) => value)
}
