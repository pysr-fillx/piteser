import type { ReactNode } from 'react'
import { Tabs } from '@base-ui/react/tabs'
import { PageTitle } from './page-title.tsx'

type Entry<T extends string> = { id: T; name: string; icon: ReactNode; detail: string }

export function Directory<T extends string>({
  title,
  label,
  sample,
  entries,
  selected,
  select,
  refresh,
  children,
}: {
  title: string
  label: string
  sample: boolean
  entries: readonly Entry<T>[]
  selected: T
  select: (id: T) => void
  refresh: ReactNode
  children: ReactNode
}) {
  return (
    <Tabs.Root
      orientation="vertical"
      className="directory"
      value={selected}
      onValueChange={(value) => {
        const entry = entries.find((item) => item.id === value)
        if (entry) select(entry.id)
      }}
    >
      <aside className="directory-sidebar" aria-label={label}>
        <div className="page-head">
          <PageTitle title={title} sample={sample} />
        </div>
        <Tabs.List className="directory-list" aria-label={title} activateOnFocus>
          {entries.map((item) => (
            <Tabs.Tab key={item.id} value={item.id} className="directory-option">
              {item.icon}
              <span>
                <span className="block font-medium">{item.name}</span>
                <span className="mt-0.5 block text-xs text-muted">{item.detail}</span>
              </span>
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {refresh}
      </aside>
      {children}
    </Tabs.Root>
  )
}
