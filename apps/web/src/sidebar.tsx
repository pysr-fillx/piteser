import { useState } from 'react'
import { Check, Ellipsis, PanelLeftClose, Plus, Search, Settings2, Trash2, X } from 'lucide-react'
import type { Workspace } from '@piteser/core'
import { Button, cn, Menu } from '@piteser/ui'
import { Orb } from './welcome.tsx'
import { type Tool, tools, sourceLabel } from './tools.tsx'

function time(stamp: number) {
  const date = new Date(stamp)
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function Sidebar({
  state,
  active,
  select,
  remove,
  open,
  close,
  compact,
}: {
  state: Workspace
  active: string
  select: (id: string) => void
  remove: (id: string) => void
  open: (tool: Tool) => void
  close: () => void
  compact: boolean
}) {
  const [filter, set] = useState('')
  const count = state.approvals.filter((item) => item.status === 'pending').length
  const threads = state.threads.filter((t) => t.title.toLowerCase().includes(filter.toLowerCase()))
  return (
    <aside className="sidebar flex h-full flex-col">
      <div className="flex items-center gap-2 px-2 py-3">
        <Orb className="ml-2 size-7" />
        <span className="text-[19px] font-semibold tracking-tight">Piteser</span>
        <Button
          size="icon"
          variant="ghost"
          className="ml-auto text-muted-foreground"
          aria-label="Close sidebar"
          onClick={close}
        >
          {compact ? <X className="size-5" /> : <PanelLeftClose className="size-[18px]" />}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
        <Button
          className="mb-3 h-11 w-full justify-start rounded-xl px-3"
          onClick={() => select('')}
        >
          <Plus className="size-[18px]" />
          New chat
        </Button>
        <nav aria-label="Workspace">
          {tools.map(({ key, label, icon: Icon }) => (
            <Button
              key={key}
              variant="ghost"
              className="h-11 w-full justify-start gap-3 px-3"
              onClick={() => open(key)}
            >
              <Icon className="size-[18px] text-muted-foreground" />
              {label}
              {key === 'approvals' && count > 0 && (
                <span className="ml-auto rounded-full bg-primary px-2 py-0.5 text-xs text-primary-foreground">
                  {count}
                </span>
              )}
            </Button>
          ))}
        </nav>
        <section className="mt-5 border-t pt-4">
          <h2 className="section-label mb-2 px-2">Chats</h2>
          {state.threads.length > 3 && (
            <div className="relative mb-2">
              <Search className="absolute top-3 left-3 size-4 text-muted-foreground" />
              <input
                className="h-10 w-full rounded-xl border bg-background pr-2 pl-9 text-sm"
                type="search"
                aria-label="Search chats"
                placeholder="Search chats"
                value={filter}
                onChange={(e) => set(e.target.value)}
              />
            </div>
          )}
          {!threads.length && (
            <p className="px-2 py-1 text-[13px] leading-relaxed text-muted-foreground">
              {filter ? 'No chats found.' : 'Your conversations will appear here.'}
            </p>
          )}
          {threads.map((t) => (
            <div
              key={t.id}
              className={cn(
                'group flex items-center rounded-xl hover:bg-accent',
                t.id === active && 'bg-accent',
              )}
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-2.5 text-left"
                onClick={() => select(t.id)}
                aria-current={active === t.id ? 'page' : undefined}
              >
                <Orb
                  className={cn(
                    'size-7',
                    t.source === 'slack' && 'hue-rotate-90',
                    t.source === 'telegram' && 'hue-rotate-310',
                  )}
                />
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{t.title}</p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {t.running ? 'Thinking…' : sourceLabel[t.source] + ' · ' + time(t.updatedAt)}
                  </p>
                </div>
              </button>
              {!t.running && (
                <Menu
                  trigger={
                    <Button
                      aria-label={'Chat options for ' + t.title}
                      size="icon-sm"
                      variant="ghost"
                      className="text-muted-foreground"
                    >
                      <Ellipsis />
                    </Button>
                  }
                  items={[
                    {
                      label: 'Delete chat',
                      icon: <Trash2 />,
                      danger: true,
                      onSelect: () => remove(t.id),
                    },
                  ]}
                />
              )}
            </div>
          ))}
        </section>
      </div>
      <div className="border-t px-3 py-2">
        <Button
          aria-label="Settings"
          className="h-11 w-full justify-start gap-3 px-3"
          variant="ghost"
          onClick={() => open('settings')}
        >
          <Settings2 className="size-[18px]" />
          Settings
          <Check className="ml-auto size-3.5 text-emerald-600" />
          <span className="-ml-2 text-xs font-normal text-muted-foreground">Paired</span>
        </Button>
      </div>
    </aside>
  )
}
