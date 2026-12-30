import { id, projectNames } from '@piteser/core'
import {
  agentsQuery,
  agentsResult,
  type AgentDetail,
  type AgentProfile,
  type AgentsQuery,
} from '@piteser/core/operations/agents'
import {
  Badge,
  Card,
  EmptyState,
  href,
  Input,
  QueryState,
  ToolIcon,
  useDomain,
} from '@piteser/dashboard'
import { Button, cn } from '@piteser/ui'
import {
  Activity,
  ArrowUpRight,
  Bot,
  Boxes,
  Cable,
  CalendarCheck2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  ClipboardCheck,
  CodeXml,
  Cpu,
  Network,
  Search,
  ShieldCheck,
  UserRoundMinus,
  UsersRound,
  type LucideIcon,
} from 'lucide-react'
import { useId, useState } from 'react'
import { Assignments, ModelCalls } from './history.tsx'

const positions = {
  coordinator: { title: 'Coordinator', icon: Network },
  specialist: { title: 'Specialist', icon: Bot },
  former: { title: 'Former agent', icon: UserRoundMinus },
}
const specialists = new Map<string, LucideIcon>([
  ['planner', CalendarCheck2],
  ['reviewer', ClipboardCheck],
  ['cashmine-engineer', CodeXml],
  ['cashmine-maintainer', ShieldCheck],
  ['fillx-engineer', CodeXml],
])

function identity(person: AgentProfile) {
  const { title, icon } = positions[person.position]
  return {
    title,
    Icon: person.position === 'specialist' ? (specialists.get(person.id) ?? icon) : icon,
  }
}

const states = [
  { label: 'Ready', color: 'bg-slate-400' },
  { label: 'Active', color: 'bg-sky-500' },
  { label: 'Attention', color: 'bg-amber-500' },
  { label: 'Closed', color: 'bg-emerald-500' },
]

function Person({
  person,
  selected,
  inspect,
}: {
  person: AgentProfile
  selected: boolean
  inspect: () => void
}) {
  const { Icon, title } = identity(person)
  const description = useId()
  // Active and attention are disjoint subsets of open. The bar partitions all assignments.
  const counts = [
    person.open - person.active - person.attention,
    person.active,
    person.attention,
    person.closed,
  ]
  const total = person.open + person.closed
  const breakdown = states.map(({ label }, i) => label + ' ' + counts[i]).join(' · ')
  return (
    <button
      type="button"
      onClick={inspect}
      aria-label={'Inspect ' + person.name}
      aria-describedby={description}
      aria-pressed={selected}
      className={cn(
        'grid w-full min-w-0 gap-2 rounded-lg px-2.5 py-2 text-left transition-colors',
        selected ? 'bg-primary/10' : 'hover:bg-secondary',
      )}
    >
      <span className="flex items-center gap-2.5">
        <span
          className={cn(
            'grid size-8 shrink-0 place-items-center rounded-lg',
            selected ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground',
          )}
        >
          <Icon aria-hidden className="size-[18px]" />
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="font-semibold leading-5">{person.name}</span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
            {title}
            {person.route && !person.route.available && (
              <span className="text-destructive">Model unavailable</span>
            )}
            {!!person.active && (
              <span
                className="inline-flex items-center gap-1 font-medium text-sky-800 dark:text-sky-300"
                title="In progress"
              >
                <Activity aria-hidden className="size-3.5" />
                {person.active}
              </span>
            )}
            {!!person.attention && (
              <span
                className="inline-flex items-center gap-1 font-medium text-amber-800 dark:text-amber-300"
                title="Needs attention"
              >
                <CircleAlert aria-hidden className="size-3.5" />
                {person.attention}
              </span>
            )}
          </span>
        </span>
        <span className="grid shrink-0 justify-items-end gap-0.5 text-xs leading-4 tabular-nums">
          <span className="font-medium">{person.open} open</span>
          <span className="text-muted-foreground">{person.closed} closed</span>
        </span>
        {selected && <ChevronRight aria-hidden className="size-4 shrink-0 text-primary" />}
      </span>
      <span id={description} className="sr-only">
        {title} · {breakdown}
        {person.route && !person.route.available && ' · Model unavailable'}
      </span>
      <span
        aria-hidden
        title={breakdown}
        className="flex h-1.5 gap-px overflow-hidden rounded-full bg-secondary"
      >
        {total > 0 &&
          states.map(({ label, color }, i) =>
            counts[i] ? <span key={label} className={color} style={{ flex: counts[i] }} /> : null,
          )}
      </span>
    </button>
  )
}

function Responsibility({ text }: { text: string }) {
  // Keep the remit visible while leaving long operating instructions available on demand.
  const parts = text.length > 160 ? /^(.{12,160}?[.!?。])\s+([\s\S]+)$/u.exec(text) : null
  return (
    <div className="text-[13px] leading-5">
      <p className="whitespace-pre-wrap">{parts?.[1] ?? text}</p>
      {parts && (
        <details className="group mt-0.5">
          <summary className="inline-flex list-none items-center gap-1 text-xs font-medium text-primary hover:underline">
            Role details <ChevronDown aria-hidden className="size-3.5 group-open:rotate-180" />
          </summary>
          <p className="mt-1 whitespace-pre-wrap">{parts[2]}</p>
        </details>
      )}
    </div>
  )
}

function Profile({ person, detail }: { person: AgentProfile; detail: AgentDetail }) {
  const { Icon, title } = identity(person)
  return (
    <Card
      className={cn(
        'grid min-w-0',
        person.position !== 'former' && '@[41rem]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]',
      )}
    >
      <div className="grid min-w-0 content-start gap-2 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="grid size-7 place-items-center rounded-lg bg-primary/10 text-primary">
            <Icon aria-hidden className="size-4" />
          </span>
          <h2 className="text-base font-semibold tracking-tight">{person.name}</h2>
          <Badge className="py-0.5">{title}</Badge>
          <code
            className="ml-auto min-w-0 select-all text-xs text-muted-foreground"
            title="Agent ID"
          >
            {person.id}
          </code>
        </div>
        {detail.responsibility ? (
          <Responsibility key={person.id} text={detail.responsibility} />
        ) : (
          <p className="text-sm text-muted-foreground">
            This agent has left the team. Its recorded work remains available.
          </p>
        )}
        {person.route && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <Cpu aria-hidden className="size-4 text-muted-foreground" />
            <span className="sr-only">Default model</span>
            <span className="font-medium" title="Default model">
              {person.route.provider} / {person.route.model}
            </span>
            <Badge className="py-0.5" tone={person.route.available ? 'success' : 'danger'}>
              {person.route.available ? (
                <CircleCheck aria-hidden className="size-3.5" />
              ) : (
                <CircleAlert aria-hidden className="size-3.5" />
              )}
              {person.route.available ? 'Listed by provider' : 'Unavailable'}
            </Badge>
          </div>
        )}
        {person.position !== 'former' && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Boxes aria-hidden className="size-4 text-muted-foreground" />
            <span className="text-muted-foreground">Projects</span>
            {person.projects.map((project) => (
              <Badge className="px-1.5 py-0.5" key={project}>
                {projectNames[project]}
              </Badge>
            ))}
            {!person.projects.length && <span>No project memberships</span>}
          </div>
        )}
      </div>
      {person.position !== 'former' && (
        <div className="grid min-w-0 content-start gap-2 border-t p-3 @[41rem]:border-t-0 @[41rem]:border-l">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 font-semibold">
              <Cable aria-hidden className="size-4 text-primary" />
              Tools
              <Badge className="py-0.5 tabular-nums">{detail.tools.length}</Badge>
            </h3>
            <a
              href={href('tools', { agent: person.id })}
              aria-label={'Tools for ' + person.name}
              className="flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              Check access <ArrowUpRight aria-hidden className="size-3.5" />
            </a>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {detail.tools.map((tool) => (
              <a
                key={tool.id}
                href={href('tools', { agent: person.id, id: tool.id })}
                className="flex min-w-0 items-center gap-1.5 rounded-md border px-2 py-1 text-xs hover:border-primary/50 hover:bg-secondary"
              >
                <ToolIcon id={tool.id} compact />
                <span>
                  {tool.label} <span className="text-muted-foreground">· {tool.mode}</span>
                </span>
              </a>
            ))}
            {!detail.tools.length && (
              <p className="text-sm text-muted-foreground">No assigned tools</p>
            )}
          </div>
        </div>
      )}
    </Card>
  )
}

function initialInput(): AgentsQuery {
  const params = new URLSearchParams(location.search)
  return {
    id: id.safeParse(params.get('id')).data,
    scope: agentsQuery.shape.scope.safeParse(params.get('scope')).data,
  }
}

export default function Agents() {
  const [input, setInput] = useState(initialInput)
  const [search, setSearch] = useState('')
  // Preserve scroll and keyboard focus in the roster while a selection loads.
  // Never reuse the previous agent's detail under a different identity.
  const [previousRoster, setPreviousRoster] = useState<AgentProfile[]>([])
  const query = useDomain('agents', agentsResult, input)
  const data = query.data
  if (!data && !previousRoster.length) return <QueryState query={query} />
  const agents = data?.agents ?? previousRoster
  const detail = data?.selected
  const person = agents.find((agent) => agent.id === (detail?.id ?? input.id))
  const needle = search.trim().toLowerCase()
  const roster = agents.filter((agent) =>
    [agent.name, agent.id, agent.position, ...agent.projects].some((field) =>
      field.toLowerCase().includes(needle),
    ),
  )
  function select(next: AgentsQuery) {
    const url = new URL(location.href)
    if (next.id) url.searchParams.set('id', next.id)
    else url.searchParams.delete('id')
    if (next.scope && next.scope !== 'open') url.searchParams.set('scope', next.scope)
    else url.searchParams.delete('scope')
    history.replaceState(history.state, '', url)
    setPreviousRoster(agents)
    setInput(next)
  }
  return (
    <div className="grid min-w-0 items-start gap-3 md:grid-cols-[clamp(16rem,26%,20rem)_minmax(0,1fr)]">
      <Card role="region" aria-label="Agent roster" className="min-w-0 md:sticky md:top-3">
        <div className="grid min-w-0 gap-2 border-b p-3">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 font-semibold">
              <UsersRound aria-hidden className="size-4 text-primary" />
              Agent roster
            </h2>
            <Badge className="py-0.5">
              {roster.length}
              {needle && ' of ' + agents.length}
            </Badge>
          </div>
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground"
            />
            <Input
              type="search"
              aria-label="Search agents"
              placeholder="Name, ID or project"
              className="h-8 pl-8"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
            {states.map(({ label, color }) => (
              <span key={label} className="flex items-center gap-1">
                <span aria-hidden className={cn('size-1.5 rounded-sm', color)} />
                {label}
              </span>
            ))}
          </div>
        </div>
        <div className="grid max-h-40 min-w-0 gap-1 overflow-y-auto p-1.5 md:max-h-[calc(100dvh-10rem)]">
          {roster.map((agent) => (
            <Person
              key={agent.id}
              person={agent}
              selected={agent.id === person?.id}
              inspect={() => select({ id: agent.id })}
            />
          ))}
          {!roster.length && <p className="px-3 py-3 text-muted-foreground">No matching agents</p>}
        </div>
      </Card>
      <section aria-label="Agent details" className="@container grid min-w-0 gap-3">
        {!data ? (
          <QueryState query={query} />
        ) : person && detail ? (
          <>
            <Profile person={person} detail={detail} />
            <div className="grid min-w-0 items-start gap-3 @[51rem]:grid-cols-2">
              <Assignments person={person} detail={detail} input={input} select={select} />
              <ModelCalls calls={detail.calls} observedAt={data.observedAt} />
            </div>
          </>
        ) : (
          <EmptyState title="Agent unavailable" description="Choose another agent from the roster.">
            {!!data.agents.length && (
              <Button variant="outline" size="sm" onClick={() => select({})}>
                Show first agent
              </Button>
            )}
          </EmptyState>
        )}
      </section>
    </div>
  )
}
