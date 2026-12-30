import { projectNames } from '@piteser/core'
import {
  automationFocus,
  automationsResult,
  type AutomationFocus,
  type AutomationsQuery,
} from '@piteser/core/operations/automations'
import {
  Badge,
  Card,
  EmptyState,
  Input,
  QueryState,
  SourceIcon,
  ToolIcon,
  useDomain,
} from '@piteser/dashboard'
import { Button, cn } from '@piteser/ui'
import { CalendarDays, ChevronRight, MessagesSquare, Search, Workflow } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { Releases } from './Releases.tsx'
import { Forecast } from './Forecast.tsx'
import { monitorLabel, Slack } from './Slack.tsx'
import { RuleStatus, Schedule, TriggerIcon, triggerLabel, WorkflowDetail } from './Workflow.tsx'

function initialInput(): AutomationsQuery | null {
  const params = new URLSearchParams(location.search)
  const kind = params.get('kind')
  if (kind === null && !params.has('id')) return {}
  const focus = automationFocus.safeParse(
    params.has('id') ? { kind, id: params.get('id') } : { kind },
  ).data
  return focus ? { focus } : null
}

function Entry({
  label,
  title,
  caption,
  icon,
  indicator,
  active,
  open,
}: {
  label: string
  title: string
  caption: string
  icon: ReactNode
  indicator?: ReactNode
  active: boolean
  open: () => void
}) {
  const description = useId()
  return (
    <button
      type="button"
      aria-label={'Inspect ' + label}
      aria-describedby={description}
      aria-pressed={active}
      onClick={open}
      className={cn(
        'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors',
        active ? 'bg-primary/10 ring-1 ring-primary/20 ring-inset' : 'hover:bg-secondary',
      )}
    >
      {icon}
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span className="text-[13px] leading-4.5 font-semibold">{title}</span>
          {indicator}
        </span>
        <span id={description} className="text-xs text-muted-foreground">
          {caption}
        </span>
      </span>
      {active && <ChevronRight aria-hidden className="size-3.5 shrink-0 text-primary" />}
    </button>
  )
}

export default function Automations() {
  const [input, setInput] = useState(initialInput)
  const [search, setSearch] = useState('')
  const query = useDomain('automations', automationsResult, input ?? {})
  const { data } = query
  if (!data || query.error) return <QueryState query={query} />
  const { schedules, workflows, slack } = data
  const selected = input ? data.selected : null
  const term = search.trim().toLowerCase()
  const rules = schedules.filter((rule) =>
    [rule.title, triggerLabel(rule), rule.id].some((value) => value.toLowerCase().includes(term)),
  )
  const jobs = workflows.filter((job) =>
    [job.title, job.id, job.project ?? ''].some((value) => value.toLowerCase().includes(term)),
  )
  const releases = data.releases.filter((key) =>
    (projectNames[key] + ' production releases on X').toLowerCase().includes(term),
  )
  const showSlack = 'slack monitoring'.includes(term)
  const rule = selected?.kind === 'schedule' && schedules.find((item) => item.id === selected.id)
  const job = selected?.kind === 'workflow' && workflows.find((item) => item.id === selected.id)

  function inspect(focus: AutomationFocus) {
    const url = new URL(location.href)
    url.searchParams.set('kind', focus.kind)
    if (focus.kind === 'slack') url.searchParams.delete('id')
    else url.searchParams.set('id', focus.id)
    history.replaceState(history.state, '', url)
    setInput({ focus })
  }
  const page = {
    offset: input?.offset ?? 0,
    move: (offset: number) => {
      if (!selected || selected.kind === 'schedule') return
      if (input?.focus) setInput({ focus: input.focus, offset })
      else if (selected.kind === 'slack') setInput({ focus: { kind: 'slack' }, offset })
      else if (selected.kind === 'workflow')
        setInput({ focus: { kind: selected.kind, id: selected.id }, offset })
    },
  }
  return (
    <div className="grid min-w-0 items-start gap-3 md:grid-cols-[minmax(16rem,28%)_minmax(0,1fr)] xl:grid-cols-[21.5rem_minmax(0,1fr)] 2xl:grid-cols-[23rem_minmax(0,1fr)]">
      <Card className="grid min-w-0 gap-1 p-1.5">
        <div className="relative m-0.5 mb-0">
          <Search className="absolute top-2 left-2.5 size-4 text-muted-foreground" aria-hidden />
          <Input
            type="search"
            className="h-8 pl-8 text-[13px]"
            aria-label="Search automations"
            value={search}
            maxLength={160}
            placeholder="Search automations"
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="max-h-52 overflow-y-auto p-0.5 md:max-h-[calc(100dvh-11rem)]">
          {rules.length > 0 && (
            <h2 className="flex items-center gap-1.5 px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
              <CalendarDays aria-hidden className="size-3.5 text-amber-700 dark:text-amber-300" />
              Schedules · {rules.length}
            </h2>
          )}
          {rules.map((item) => (
            <Entry
              key={item.id}
              label={'schedule ' + item.title}
              title={item.title}
              caption={triggerLabel(item)}
              icon={
                <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-amber-500/10">
                  <TriggerIcon rule={item} />
                </span>
              }
              indicator={<RuleStatus rule={item} />}
              active={!!rule && rule.id === item.id}
              open={() => inspect({ kind: 'schedule', id: item.id })}
            />
          ))}
          {jobs.length > 0 && (
            <h2 className="flex items-center gap-1.5 px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
              <Workflow aria-hidden className="size-3.5 text-primary" />
              Workflows · {jobs.length}
            </h2>
          )}
          {jobs.map((item) => (
            <Entry
              key={item.id}
              label={'workflow ' + item.title}
              title={item.title}
              caption={
                (item.kind === 'research' ? 'Research' : 'Delivery check') +
                (item.project ? ' · ' + projectNames[item.project] : '')
              }
              icon={
                <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                  <Workflow aria-hidden className="size-4" />
                </span>
              }
              indicator={
                !item.eligible ? (
                  <Badge tone="danger">Check team</Badge>
                ) : (
                  item.pending && <Badge tone="warning">Draft open</Badge>
                )
              }
              active={!!job && job.id === item.id}
              open={() => inspect({ kind: 'workflow', id: item.id })}
            />
          ))}
          {!term && !schedules.length && !workflows.length && (
            <p className="px-3 py-2 text-muted-foreground">No schedules or workflows configured.</p>
          )}
          {showSlack && (
            <>
              <h2 className="flex items-center gap-1.5 px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                <MessagesSquare aria-hidden className="size-3.5 text-sky-700 dark:text-sky-300" />
                Messaging
              </h2>
              <Entry
                label="Slack monitoring"
                title="Slack monitoring"
                caption={monitorLabel(slack)}
                icon={<ToolIcon id="slack" />}
                active={selected?.kind === 'slack'}
                open={() => inspect({ kind: 'slack' })}
              />
            </>
          )}
          {releases.map((project) => (
            <Entry
              key={'release-' + project}
              label={projectNames[project] + ' releases on X'}
              title={projectNames[project] + ' releases on X'}
              caption="Production release history"
              icon={<SourceIcon source="release" className="mx-1.5 size-4" />}
              active={selected?.kind === 'release' && selected.id === project}
              open={() => inspect({ kind: 'release', id: project })}
            />
          ))}
          {!showSlack && !rules.length && !jobs.length && !releases.length && (
            <div className="grid justify-items-start gap-2 p-3">
              <p>No matching automations</p>
              <Button size="sm" variant="outline" onClick={() => setSearch('')}>
                Clear search
              </Button>
            </div>
          )}
        </div>
      </Card>
      <div className="grid min-w-0 gap-3">
        {!selected && (
          <EmptyState
            title="Automation unavailable"
            description="Select a current workflow, schedule or monitor."
          />
        )}
        {rule && selected?.kind === 'schedule' && (
          <Schedule
            rule={rule}
            observedAt={query.dataUpdatedAt}
            detail={selected}
            inspect={inspect}
            hasWorkflow={workflows.some((item) => item.id === rule.workflowId)}
          />
        )}
        {job && selected?.kind === 'workflow' && (
          <WorkflowDetail
            job={job}
            detail={selected}
            rules={schedules.filter((item) => item.workflowId === job.id)}
            inspect={inspect}
            page={page}
          />
        )}
        {selected?.kind === 'slack' && <Slack settings={slack} detail={selected} page={page} />}
        {selected?.kind === 'release' && <Releases detail={selected} page={page} />}
        {(selected?.kind === 'workflow' || selected?.kind === 'schedule') && (
          <Forecast
            rules={rules}
            at={query.dataUpdatedAt}
            inspect={inspect}
            active={rule ? rule.id : undefined}
          />
        )}
      </div>
    </div>
  )
}
