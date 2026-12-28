import { useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Inbox,
  MessagesSquare,
  Paperclip,
  Search,
  Send,
  Settings,
} from 'lucide-react'
import { botLabel, type Workspace } from '@piteser/core'
import { Button, cn } from '@piteser/ui'
import { toolAccess, type ToolAccess } from './agent-access.ts'
import { available, BotAvatar } from './bots.tsx'
import { tools, type Tool } from './tools.tsx'

function WhoHasAccess({ entry, state }: { entry: ToolAccess; state: Workspace }) {
  const [expanded, toggle] = useState(false)
  const { label, agents, mode, detail } = entry
  return (
    <div className="border-b last:border-b-0">
      <button
        className="flex min-h-12 w-full items-center gap-2 rounded-xl px-1.5 py-2 text-left hover:bg-secondary"
        aria-label={'Who can use ' + label}
        aria-expanded={expanded}
        onClick={() => toggle(!expanded)}
      >
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <span className="text-sm font-medium">{label}</span>
          <span className="text-xs text-muted-foreground">{agents.length ? mode : 'Off'}</span>
        </span>
        <span aria-hidden className="flex shrink-0 items-center -space-x-1.5">
          {agents.slice(0, 3).map((bot) => (
            <BotAvatar
              key={bot.id}
              name={bot.name}
              id={bot.id}
              className="size-6 rounded-full ring-2 ring-background"
            />
          ))}
          {agents.length > 3 && (
            <span className="grid size-6 place-items-center rounded-full bg-accent text-[11px] tabular-nums ring-2 ring-background">
              +{agents.length - 3}
            </span>
          )}
        </span>
        <ChevronDown
          className={cn('size-4 shrink-0 text-muted-foreground', expanded && 'rotate-180')}
        />
      </button>
      {expanded && (
        <div className="space-y-2 px-1.5 pb-3 text-sm">
          {agents.length ? (
            <ul className="flex flex-wrap gap-2">
              {agents.map((bot) => (
                <li
                  key={bot.id}
                  className="flex min-w-0 items-center gap-1.5 rounded-xl bg-secondary py-1 pr-2 pl-1 text-xs"
                >
                  <BotAvatar name={bot.name} id={bot.id} className="size-5" />
                  <span className="wrap-anywhere">
                    {botLabel(bot)}
                    {!available(state, bot) && ' · Model unavailable'}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p>No agent has access.</p>
          )}
          <p className="text-muted-foreground">{detail}</p>
        </div>
      )}
    </div>
  )
}

export function WorkspaceTools({
  state,
  open,
  pending,
  settings,
  openInbox,
  openBoard,
}: {
  state: Workspace
  open: (tool: Tool) => void
  pending: number
  settings: boolean
  openInbox?: () => void
  openBoard?: () => void
}) {
  const [search, filter] = useState('')
  const query = search.trim().toLowerCase()
  const openTasks = state.tasks.filter((item) => !item.done).length
  const descriptions = {
    bots: state.bots.length + ' agents · Roles and access',
    tasks: openTasks ? openTasks + ' open' : 'Plan and assign work',
    memory:
      state.memories.length +
      ' saved' +
      (state.automaticMemory === undefined
        ? ''
        : state.automaticMemory
          ? ' · Learning on'
          : ' · Learning off'),
    approvals: pending ? pending + ' to review' : 'Decisions and history',
    search: 'GitHub, Notion and Gmail',
  }
  const colors = {
    bots: 'bg-rose-500/10 text-rose-600 dark:text-rose-300',
    tasks: 'bg-blue-500/10 text-blue-600 dark:text-blue-300',
    memory: 'bg-violet-500/10 text-violet-600 dark:text-violet-300',
    approvals: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
    search: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  }
  const shortcuts = [
    ...tools.map(({ key, label, icon }) => ({
      label,
      icon,
      detail: descriptions[key],
      color: colors[key],
      action: () => open(key),
    })),
    {
      label: 'Discussion board',
      icon: MessagesSquare,
      detail: 'Private team research',
      color: colors.tasks,
      action: openBoard,
    },
    {
      label: 'Channel inbox',
      icon: Inbox,
      detail: 'Slack and Telegram history',
      color: colors.memory,
      action: openInbox,
    },
    {
      label: 'Channel files',
      icon: Paperclip,
      detail: 'Review bot file transfers',
      color: colors.approvals,
      action: () => open('channel-files'),
    },
    {
      label: 'Telegram · Scribe',
      icon: Send,
      detail: 'Personal rooms · Only you',
      color: colors.tasks,
      action: () => open('telegram'),
    },
  ].filter(
    ({ label, detail, action }) => action && (label + ' ' + detail).toLowerCase().includes(query),
  )
  const access = toolAccess(state).filter((entry) =>
    [entry.label, ...entry.agents.map(botLabel)].some((value) =>
      value.toLowerCase().includes(query),
    ),
  )
  return (
    <div className="@container min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="mx-auto max-w-2xl px-4 pb-6">
        <div className="mb-2 flex min-h-11 items-center justify-between">
          <h1 className="text-2xl font-semibold tracking-[-.04em]">Tools</h1>
          {settings && (
            <Button
              variant="ghost"
              aria-label="Settings"
              size="icon"
              onClick={() => open('settings')}
            >
              <Settings className="size-5" />
            </Button>
          )}
        </div>
        <label className="relative mb-3 block">
          <Search className="pointer-events-none absolute top-3.5 left-3.5 size-4 text-muted-foreground" />
          <input
            aria-label="Find tools or agents"
            className="field h-11 pl-10"
            type="search"
            placeholder="Find tools or agents"
            value={search}
            onChange={(e) => filter(e.target.value)}
          />
        </label>
        {!!shortcuts.length && (
          <nav aria-label="Workspace tools" className="grid items-stretch gap-x-3 @lg:grid-cols-2">
            {shortcuts.map(({ label, icon: Icon, detail, color, action }) => (
              <button
                key={label}
                className="flex min-w-0 items-center gap-2.5 rounded-xl px-1 py-2 text-left hover:bg-secondary"
                aria-label={label}
                onClick={action}
              >
                <span className={cn('grid size-9 shrink-0 place-items-center rounded-xl', color)}>
                  <Icon className="size-[19px]" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{label}</span>
                  <span className="block text-xs text-muted-foreground">{detail}</span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
            ))}
          </nav>
        )}
        {!!access.length && (
          <section className="mt-3 border-t pt-4" aria-label="Agent tool access">
            <h2 className="px-1.5 font-semibold tracking-tight">Agent access</h2>
            <p className="mb-2 px-1.5 text-[13px] text-muted-foreground">
              Choose a tool to see its agents and limits.
            </p>
            {access.map((entry) => (
              <WhoHasAccess state={state} key={entry.id} entry={entry} />
            ))}
          </section>
        )}
        {!access.length && !shortcuts.length && (
          <p role="status" className="py-5 text-center text-sm text-muted-foreground">
            No matching tools or agents.
          </p>
        )}
      </div>
    </div>
  )
}
