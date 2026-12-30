import { EventLegend, EventStrip } from './EventStrip.tsx'
import { Replies, type ReplyProps } from './Replies.tsx'
import { projectNames } from '@piteser/core'
import { type WorkBoard, type WorkItem, type WorkRef } from '@piteser/core/operations/work'
import { reviewHref, type ReviewTarget } from '@piteser/core/operations/review'
import {
  Card,
  href,
  WorkBadge,
  sourceLabels,
  SourceIcon,
  Delivery,
  StageFlow,
} from '@piteser/dashboard'
import { AgentAvatar, Button, cn } from '@piteser/ui'
import {
  Activity,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Circle,
  Clock3,
  CircleAlert,
  Inbox,
  CircleDashed,
  Workflow,
  GitBranch,
  ChevronRight,
  Users,
  ListTree,
  ClipboardList,
  Fingerprint,
  Network,
  MessageSquareReply,
  UserCheck,
  ScanSearch,
  ListChecks,
} from 'lucide-react'

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const shortTime = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' })
const shortDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })

type CollectionProps = { items: WorkItem[]; open: (ref: WorkRef) => void }

function Source({ item }: { item: WorkItem }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <SourceIcon source={item.source} />
      {sourceLabels[item.source]}
      {item.project && ' · ' + projectNames[item.project]}
    </span>
  )
}

function Assignees({ item }: { item: WorkItem }) {
  const [first, ...others] = [...item.agents].sort(
    (a, b) => Number(a.role === 'coordinator') - Number(b.role === 'coordinator'),
  )
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      {first ? (
        <AgentAvatar id={first.id} name={first.name} className="size-5" />
      ) : (
        <Bot aria-hidden className="size-3.5 shrink-0" />
      )}
      <span className="truncate">
        {first?.name ?? (item.kind === 'question' ? 'Awaiting assignment' : 'No named agent')}
      </span>
      {others.length > 0 && <span>+{others.length}</span>}
    </span>
  )
}

const lanes = [
  {
    name: 'Attention',
    Icon: CircleAlert,
    color: 'text-amber-600 dark:text-amber-300',
    key: 'attention',
  },
  { name: 'Ready', Icon: CircleDashed, color: 'text-slate-500', key: 'ready' },
  {
    name: 'In progress',
    Icon: Clock3,
    color: 'text-sky-600 dark:text-sky-300',
    key: 'active',
  },
  {
    name: 'Closed',
    Icon: CheckCircle2,
    color: 'text-emerald-600 dark:text-emerald-300',
    key: 'closed',
  },
] satisfies { name: string; Icon: typeof Circle; color: string; key: keyof WorkBoard }[]

function LaneIndex({ board, total }: { board: WorkBoard; total: number }) {
  return (
    <nav
      aria-label="Jump to work status"
      className="mb-2.5 grid grid-cols-4 gap-1.5 @min-[56rem]/dashboard:hidden"
    >
      {lanes.map(({ name, Icon, color, key }, index) => {
        const count = board[key].length
        return (
          <a
            key={name}
            href={count ? '#lane-' + index : undefined}
            aria-disabled={!count}
            className={cn(
              'relative grid min-w-0 justify-items-center gap-0.5 overflow-hidden rounded-lg border bg-card px-0.5 py-1.5 text-xs font-medium hover:border-primary',
              !count && 'opacity-60',
            )}
          >
            <span className="flex items-center gap-1.5 font-semibold tabular-nums">
              <Icon aria-hidden className={cn('size-3.5', color)} />
              {count}
            </span>
            <span className="text-[11px] max-[360px]:text-[10px]">{name}</span>
            <span
              aria-hidden
              className={cn('absolute bottom-0 left-0 h-0.5 bg-current', color)}
              style={{ width: (count / total) * 100 + '%' }}
            />
          </a>
        )
      })}
    </nav>
  )
}

export function Kanban({
  board,
  open,
  replies,
}: Pick<CollectionProps, 'open'> & { board: WorkBoard; replies: ReplyProps }) {
  const columns = lanes.map(({ name, Icon, color, key }, index) => {
    const cards = board[key]
    return (
      <section
        key={name}
        id={'lane-' + index}
        tabIndex={-1}
        aria-label={name}
        className={cn(
          'grid min-w-0 scroll-mt-3 gap-2',
          !cards.length && '@max-[56rem]/dashboard:hidden',
        )}
      >
        <h2 className="flex min-h-10 items-center gap-2 border-b px-1 pb-2 text-sm font-semibold">
          <Icon aria-hidden className={cn('size-4', color)} />
          {name}
          <span className="rounded-md bg-foreground/5 px-1.5 py-0.5 text-xs text-muted-foreground tabular-nums">
            {cards.length}
          </span>
        </h2>
        {!cards.length && (
          <p className="rounded-xl border border-dashed py-4 text-center text-xs text-muted-foreground">
            No items
          </p>
        )}
        {cards.map((item) => (
          <Card
            key={item.kind + item.id}
            className="min-w-0 transition-colors hover:border-primary/50 focus-within:border-primary"
          >
            <button
              className="grid w-full min-w-0 gap-2 rounded-xl p-3 text-left"
              onClick={() => open(item)}
            >
              <span className="flex flex-wrap items-center justify-between gap-1">
                <Source item={item} />
                {(key === 'attention' || key === 'closed') && <WorkBadge status={item.status} />}
              </span>
              <span className="line-clamp-3 text-[14px] leading-[1.4] font-[585] tracking-[-.015em] wrap-anywhere">
                {item.title}
              </span>
              {item.delivery ? (
                <Delivery summary={item.delivery} compact />
              ) : (
                <span className="text-xs leading-4 text-muted-foreground">{item.detail}</span>
              )}
              <span className="mt-1 flex min-w-0 items-center justify-between gap-1.5">
                <Assignees item={item} />
                <time
                  dateTime={new Date(item.updatedAt).toISOString()}
                  title={dateTime.format(item.updatedAt)}
                  className="shrink-0 text-xs text-muted-foreground"
                >
                  {shortDay.format(item.updatedAt)}
                </time>
              </span>
            </button>
          </Card>
        ))}
      </section>
    )
  })
  return (
    <div className="min-w-0">
      <LaneIndex
        board={board}
        total={lanes.reduce((sum, lane) => sum + board[lane.key].length, 0)}
      />
      <div className="grid min-w-0 items-start gap-3 @min-[30rem]/dashboard:grid-cols-2 @min-[56rem]/dashboard:grid-cols-4">
        {columns[0]}
        <div className="contents @min-[56rem]/dashboard:col-span-2 @min-[56rem]/dashboard:grid @min-[56rem]/dashboard:min-w-0 @min-[56rem]/dashboard:grid-cols-2 @min-[56rem]/dashboard:items-start @min-[56rem]/dashboard:gap-3">
          {columns.slice(1, 3)}
          <Replies {...replies} />
        </div>
        {columns[3]}
      </div>
    </div>
  )
}

// Keep the same work identities and page as Kanban. Detailed model/tool
// events are reachable from the item's Trace link.
export function Timeline({ items, open }: CollectionProps) {
  const groups = Map.groupBy(items, (item) => day.format(item.updatedAt))
  return (
    <div className="grid min-w-0 gap-2">
      <EventLegend />
      {Array.from(groups, ([date, group]) => (
        <section key={date}>
          <h2 className="mb-1.5 text-sm font-semibold">
            {date}{' '}
            <span className="text-xs font-normal text-muted-foreground">
              · Latest update · {dateTime.resolvedOptions().timeZone}
            </span>
          </h2>
          <ol className="ml-1.5 grid gap-2 border-l pl-4">
            {group.map((item) => (
              <li className="relative min-w-0" key={item.kind + item.id}>
                <span
                  className="absolute top-5 -left-[21px] size-2 rounded-full bg-primary ring-4 ring-background"
                  aria-hidden
                />
                <Card className="flex min-w-0 flex-col gap-1 p-1.5 transition-colors hover:border-primary/50 @min-[30rem]/dashboard:flex-row @min-[30rem]/dashboard:items-center">
                  <button
                    className="flex min-w-0 flex-1 flex-wrap items-center gap-2 rounded-lg p-1.5 text-left hover:bg-muted @min-[30rem]/dashboard:flex-nowrap"
                    onClick={() => open(item)}
                  >
                    <time
                      dateTime={new Date(item.updatedAt).toISOString()}
                      className="w-20 text-xs font-medium text-muted-foreground tabular-nums"
                    >
                      {shortTime.format(item.updatedAt)}
                    </time>
                    <span className="order-last grid min-w-0 basis-full gap-1 @min-[30rem]/dashboard:order-none @min-[30rem]/dashboard:flex-1">
                      <span className="text-sm font-semibold wrap-anywhere">{item.title}</span>
                      {item.delivery ? (
                        <Delivery summary={item.delivery} compact />
                      ) : (
                        <span className="text-xs leading-4 text-muted-foreground">
                          {item.detail}
                        </span>
                      )}
                      <span className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                        <Source item={item} />
                        <Assignees item={item} />
                      </span>
                    </span>
                    <WorkBadge status={item.status} />
                  </button>
                  <EventStrip item={item} />
                </Card>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  )
}

const roles = {
  coordinator: { name: 'Coordinator', icon: Network },
  specialist: { name: 'Specialist', icon: ScanSearch },
  assignee: { name: 'Assignee', icon: UserCheck },
  responder: { name: 'Responder', icon: MessageSquareReply },
}

const panels = {
  mention: ['Review Slack', MessageSquareReply],
  task: ['Review task', ListChecks],
  approval: ['Review action', UserCheck],
  question: ['Review brief', ClipboardList],
  draft: ['Review team', Users],
  discussion: ['Open Board', ArrowUpRight],
} as const

function ReviewLink({ target }: { target: ReviewTarget }) {
  const [label, Icon] = panels[target.kind]
  return (
    <Button asChild variant={target.kind === 'discussion' ? 'outline' : 'default'} size="sm">
      <a href={reviewHref(target)}>
        <Icon aria-hidden />
        {label}
      </a>
    </Button>
  )
}

export function WorkDetail({ item, open }: { item: WorkItem; open: CollectionProps['open'] }) {
  const { kind, id, automation, intake } = item
  return (
    <div className="grid gap-3 text-sm wrap-anywhere">
      <div className="grid gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Source item={item} />
          <WorkBadge status={item.status} />
        </div>
        <h3 className="text-lg font-semibold tracking-tight">{item.title}</h3>
        <p className="text-muted-foreground">{item.detail}</p>
      </div>
      {item.delivery && (
        <Card className="p-3">
          <Delivery summary={item.delivery} />
        </Card>
      )}
      <div className="flex flex-wrap gap-2">
        {item.review && <ReviewLink target={item.review} />}
        <Button asChild variant={item.review ? 'outline' : 'default'} size="sm">
          <a href={href('activity', { kind, id })}>
            <Activity aria-hidden />
            Trace
          </a>
        </Button>
        {intake && (
          <Button asChild variant="outline" size="sm">
            <a
              href={href('intake', {
                kind: intake.kind,
                id: intake.id,
                ...(intake.entry ? { entry: intake.entry } : {}),
              })}
            >
              <Inbox aria-hidden />
              Intake
            </a>
          </Button>
        )}
        {automation && (
          <Button asChild variant="outline" size="sm">
            <a href={href('automations', automation)}>
              <Workflow aria-hidden />
              Automations
            </a>
          </Button>
        )}
      </div>
      {!!item.events?.length && (
        <section>
          <h3 className="mb-2 flex items-center gap-1.5 font-semibold">
            <ListTree aria-hidden className="size-4 text-primary" />
            Recent events
            <span className="ml-auto text-xs font-normal text-muted-foreground">
              Last {item.events.length}
            </span>
          </h3>
          <StageFlow
            entries={item.events}
            link={(stage) => href('activity', { kind, id, stage })}
          />
        </section>
      )}
      <section>
        <h3 className="mb-2 flex items-center gap-1.5 font-semibold">
          <Users aria-hidden className="size-4 text-primary" /> Responsible agents
        </h3>
        {item.agents.length ? (
          <Card className="divide-y">
            {item.agents.map((agent) => {
              const { icon: Icon, name } = roles[agent.role]
              return (
                <a
                  href={href('agents', { id: agent.id })}
                  key={agent.id}
                  className="flex items-center gap-2 p-2 hover:bg-accent"
                >
                  <Icon className="size-4 shrink-0 text-primary" aria-hidden />
                  <span className="min-w-0 flex-1 font-medium">{agent.name}</span>
                  <span className="text-xs text-muted-foreground">{name}</span>
                  <ArrowUpRight className="size-4 shrink-0" aria-hidden />
                </a>
              )
            })}
          </Card>
        ) : (
          <p className="text-muted-foreground">
            {item.kind === 'question'
              ? 'Assignment begins when this brief is started.'
              : 'No agent identity recorded.'}
          </p>
        )}
      </section>
      {item.related?.length && (
        <section>
          <h3 className="mb-2 flex items-center gap-1.5 font-semibold">
            <GitBranch aria-hidden className="size-4 text-primary" />
            Related work
          </h3>
          <Card className="divide-y">
            {item.related.map(({ kind, id, relation, title, status, source }) => (
              <button
                key={kind + id}
                type="button"
                className="grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 p-2.5 text-left hover:bg-accent"
                onClick={() => open({ kind, id })}
              >
                <SourceIcon source={source} className="size-4" />
                <span className="grid gap-1">
                  <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    {relation === 'trigger' ? 'Triggered by' : 'Triggered'}{' '}
                    <WorkBadge status={status} />
                  </span>
                  <span className="font-medium">{title}</span>
                </span>
                <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
              </button>
            ))}
          </Card>
        </section>
      )}
      {item.prerequisites.length > 0 && (
        <section>
          <h3 className="mb-2 flex items-center gap-1.5 font-semibold">
            <ListChecks aria-hidden className="size-4 text-primary" /> Prerequisites
          </h3>
          <Card className="divide-y">
            {item.prerequisites.map((edge, i) => {
              const Icon = edge.done ? CheckCircle2 : Circle
              return (
                <button
                  key={edge.id ?? i}
                  className="flex w-full items-center gap-2.5 p-3 text-left enabled:hover:bg-accent"
                  disabled={!edge.id}
                  onClick={() => {
                    if (edge.id) open({ kind: 'task', id: edge.id })
                  }}
                >
                  <Icon
                    className={cn(
                      'size-4 shrink-0',
                      edge.done ? 'text-primary' : 'text-muted-foreground',
                    )}
                    aria-hidden
                  />
                  <span className="flex-1">{edge.title}</span>
                  <span className="text-xs text-muted-foreground">
                    {edge.done ? 'Complete' : 'Open'}
                  </span>
                </button>
              )
            })}
          </Card>
        </section>
      )}
      <section>
        <h3 className="mb-2 flex items-center gap-1.5 font-semibold">
          <ClipboardList aria-hidden className="size-4 text-primary" /> Work record
        </h3>
        <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-3 gap-y-2 text-xs leading-5">
          <dt className="text-muted-foreground">Created</dt>
          <dd>{dateTime.format(item.createdAt)}</dd>
          <dt className="text-muted-foreground">Updated</dt>
          <dd>{dateTime.format(item.updatedAt)}</dd>
          {item.facts.map(({ name, value }) => (
            <div className="contents" key={name}>
              <dt className="text-muted-foreground">{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <details key={kind + id} className="group rounded-lg border bg-card text-xs">
        <summary className="flex cursor-pointer list-none items-center gap-2 p-2.5 font-medium">
          <Fingerprint aria-hidden className="size-4 text-primary" />
          Record IDs
          <span className="rounded bg-muted px-1.5 text-muted-foreground">
            {1 + item.aliases.length}
          </span>
          <ChevronRight aria-hidden className="ml-auto size-4 group-open:rotate-90" />
        </summary>
        <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-3 gap-y-2 border-t p-2.5 leading-5">
          {[item, ...item.aliases].map((ref) => (
            <div className="contents" key={ref.kind + ref.id}>
              <dt className="text-muted-foreground capitalize">{ref.kind} ID</dt>
              <dd className="font-mono">{ref.id}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  )
}
