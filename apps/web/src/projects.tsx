import { useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Circle,
  FolderKanban,
  Inbox,
  ListChecks,
  MessageCircle,
  MessagesSquare,
  Pencil,
  Plus,
  Settings2,
  SquarePen,
  Workflow,
  type LucideIcon,
} from 'lucide-react'
import {
  activeRuns,
  botLabel,
  describeAction,
  projectKey,
  projectMembers,
  projectNames,
  specialistProject,
  taskGraph,
  type BriefItem,
  type InboxFocus,
  type ProjectKey,
  type Workspace,
} from '@piteser/core'
import { Button, Panel } from '@piteser/ui'
import { BotAvatar, coordinator, projectAccess } from './bots.tsx'
import { displayBrief, mentionText } from './mention.ts'
import { useBrief } from './briefing.tsx'
import type { Dispatch } from './tools.tsx'
import type { Section } from './sidebar.tsx'
import { DependencyPicker } from './task-dependencies.tsx'
import { projectWork } from './project-filter.tsx'
import './projects.css'

type Props = {
  state: Workspace
  dispatch: Dispatch
  project: ProjectKey | undefined
  navigate: (view: Section | 'board', project?: ProjectKey, workflowId?: string) => void
  begin: (id: string, project: ProjectKey) => void
  select: (id: string) => void
  openBoard: (id: string, entryId?: string) => void
  review: (project: ProjectKey, target?: InboxFocus) => void
  openTask: (id: string) => void
}

function Settings({
  state,
  project,
  dispatch,
  close,
}: Pick<Props, 'state' | 'dispatch'> & { project: ProjectKey; close: () => void }) {
  const current = state.projects?.find((item) => item.id === project)
  const [version] = useState(current?.version ?? 'initial')
  const [brief, edit] = useState(current?.brief ?? '')
  const candidates = state.bots.filter((b) => !b.coordinator && !specialistProject(b.id))
  const [included, setIncluded] = useState(
    () => current?.generalists ?? candidates.map((bot) => bot.id),
  )
  const [busy, setBusy] = useState(false)
  const changed = (current?.version ?? 'initial') !== version
  async function save() {
    if (busy || changed) return
    setBusy(true)
    const ok = await dispatch({
      type: 'project.update',
      id: project,
      expectedVersion: version,
      brief,
      generalists: candidates.filter((b) => included.includes(b.id)).map((b) => b.id),
    })
    if (ok) close()
    else setBusy(false)
  }
  return (
    <Panel title={projectNames[project] + ' settings'} close={close}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <label className="grid gap-2 text-sm font-medium">
          Project brief
          <textarea
            className="field py-3 leading-relaxed"
            value={brief}
            onChange={(e) => edit(e.target.value)}
            rows={5}
            maxLength={2400}
            placeholder="Goals, constraints and terminology for this project"
          />
        </label>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Every new message in a project chat includes this brief. Keep secrets out. Board posts,
          assignments and workflows use their own instructions.
        </p>
        <fieldset className="grid gap-1">
          <legend className="mb-1 text-sm font-semibold">Generalists on this project</legend>
          {candidates.map((bot) => (
            <label className="flex min-h-11 items-center gap-2 text-sm" key={bot.id}>
              <input
                type="checkbox"
                className="size-4 accent-[var(--brand)]"
                checked={included.includes(bot.id)}
                onChange={(e) =>
                  setIncluded(
                    e.target.checked
                      ? [...included, bot.id]
                      : included.filter((id) => id !== bot.id),
                  )
                }
              />
              <BotAvatar id={bot.id} name={bot.name} className="size-7" />
              {botLabel(bot)}
            </label>
          ))}
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            Piteser and matching host specialists stay on the team. Adding a generalist grants no
            repository or service access.
          </p>
        </fieldset>
        {changed && (
          <p role="alert" className="text-sm text-destructive">
            This project changed on another device. Copy any edits and reopen settings to review its
            current brief.
          </p>
        )}
        <div className="flex gap-2">
          <Button className="h-11 flex-1" variant="outline" type="button" onClick={close}>
            Cancel
          </Button>
          <Button className="h-11 flex-1" type="submit" disabled={busy || changed}>
            Save project
          </Button>
        </div>
      </form>
    </Panel>
  )
}

function AddTask({
  project,
  state,
  dispatch,
  close,
}: Pick<Props, 'state' | 'dispatch'> & { project: ProjectKey; close: () => void }) {
  const [title, edit] = useState('')
  const [botId, assign] = useState(coordinator)
  const [dependsOn, choose] = useState<string[]>([])
  const candidates = state.tasks.filter((task) => task.project === project)
  const [busy, setBusy] = useState(false)
  const team = projectMembers(project, state.bots, state.projects)
  const valid =
    !!title.trim() &&
    !busy &&
    team.some((b) => b.id === botId) &&
    dependsOn.every((id) => candidates.some((task) => task.id === id))
  async function save() {
    if (!valid) return
    setBusy(true)
    if (
      await dispatch({
        type: 'task.create',
        title,
        project,
        botId,
        ...(dependsOn.length ? { dependsOn } : {}),
      })
    )
      close()
    else setBusy(false)
  }
  return (
    <Panel title={'Add a task to ' + projectNames[project]} close={close}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <label className="grid gap-2 text-sm font-medium">
          Task
          <textarea
            required
            className="field py-3"
            rows={3}
            value={title}
            maxLength={300}
            onChange={(e) => edit(e.target.value)}
            placeholder="What needs to get done?"
          />
        </label>
        <label className="grid gap-2 text-sm font-medium">
          Assigned to
          <select className="field h-11" value={botId} onChange={(e) => assign(e.target.value)}>
            {team.map((bot) => (
              <option value={bot.id} key={bot.id}>
                {botLabel(bot)}
              </option>
            ))}
          </select>
        </label>
        {!!(candidates.length || dependsOn.length) && (
          <details>
            <summary className="cursor-pointer py-2 text-sm font-medium">
              Dependencies{dependsOn.length > 0 && ' · ' + dependsOn.length}
            </summary>
            <DependencyPicker items={candidates} ids={dependsOn} choose={choose} disabled={busy} />
          </details>
        )}
        <p className="text-sm text-muted-foreground">
          Save this task now. You can review the recipient and start work separately.
        </p>
        <Button className="h-11 w-full" type="submit" disabled={!valid}>
          Add task
        </Button>
      </form>
    </Panel>
  )
}

function count(n: number, thing: string) {
  return n + ' ' + thing + (n === 1 ? '' : 's')
}

function ProjectTile({ id, state, open }: { id: ProjectKey; state: Workspace; open: () => void }) {
  const scope = projectWork(state, id)
  const { decisions } = useBrief(scope)
  const pending = decisions.length + (scope.questions?.length ?? 0)
  const running = activeRuns(scope)
  const unread = scope.unread?.length ?? 0
  const brief = state.projects?.find((p) => p.id === id)?.brief
  const team = projectMembers(id, state.bots, state.projects)
  const jobs = scope.workflows?.length ?? 0
  const tasks = scope.tasks.filter((t) => !t.done).length
  const discussions = scope.discussions.length
  const highlights = [
    running && count(running, 'active run'),
    tasks && count(tasks, 'open task'),
    scope.threads.length && count(scope.threads.length, 'chat'),
    discussions && count(discussions, 'discussion'),
    jobs && count(jobs, 'workflow'),
  ].filter(Boolean)
  const summary = highlights.length
    ? highlights.join(' · ')
    : brief
      ? 'No open work'
      : 'Start a chat or add a brief'
  const status = [pending && pending + ' to review', unread && unread + ' unread']
    .filter(Boolean)
    .join(' · ')
  return (
    <button
      data-project={id}
      className="project-tile"
      onClick={open}
      aria-label={'Open ' + projectNames[id]}
      aria-description={[status, summary, count(team.length, 'agent')].filter(Boolean).join('. ')}
    >
      <span className="project-icon">
        <FolderKanban />
      </span>
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <strong>{projectNames[id]}</strong>
          {status && <span className="project-flag">{status}</span>}
        </span>
        {brief && <span className="mt-1 line-clamp-2 text-sm text-muted-foreground">{brief}</span>}
        <span className="project-summary">{summary}</span>
      </span>
      <span className="project-members">
        <span aria-hidden className="flex -space-x-1.5">
          {team.slice(0, 4).map((bot) => (
            <BotAvatar
              key={bot.id}
              id={bot.id}
              name={bot.name}
              className="size-6 ring-2 ring-[var(--background)]"
            />
          ))}
        </span>
        {count(team.length, 'agent')}
      </span>
      <ChevronRight className="size-4 text-muted-foreground" />
    </button>
  )
}

function Row({
  icon: Icon,
  title,
  detail,
  open,
}: {
  icon: LucideIcon
  title: string
  detail?: string | undefined
  open: () => void
}) {
  return (
    <button type="button" className="project-row" onClick={open}>
      <Icon />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 font-medium">{title}</span>
        {detail && (
          <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{detail}</span>
        )}
      </span>
      <ChevronRight />
    </button>
  )
}

function Group({
  title,
  children,
  action,
}: {
  title: string
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <section aria-label={title} className="project-group">
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  )
}

function decisionTitle(item: BriefItem) {
  switch (item.kind) {
    case 'task':
      return item.value.title
    case 'approval':
      return describeAction(item.value.action)
    case 'mention':
      return mentionText(item.value)
  }
}

export function Projects({
  state,
  project,
  navigate,
  begin,
  select,
  openBoard,
  review,
  openTask,
  dispatch,
}: Props) {
  const [panel, show] = useState<'settings' | 'task'>()
  const scope = project ? projectWork(state, project) : state
  const { decisions } = useBrief(scope)
  const questions = scope.questions ?? []
  const profile = state.projects?.find((p) => p.id === project)
  const link = (id: ProjectKey) => navigate('projects', id)
  if (!project)
    return (
      <section className="workspace-page" aria-label="Projects">
        <div className="page-content">
          <header className="page-heading">
            <h1>Projects</h1>
          </header>
          <div className="project-grid">
            {projectKey.options.map((id) => (
              <ProjectTile id={id} state={state} key={id} open={() => link(id)} />
            ))}
          </div>
        </div>
      </section>
    )
  const team = projectMembers(project, state.bots, state.projects)
  const name = projectNames[project]
  const jobs = scope.workflows ?? []
  const schedules = scope.schedules ?? []
  const direct = scope.threads.toSorted((a, b) => b.updatedAt - a.updatedAt)
  const posts = scope.discussions
    .map((p) => displayBrief(p, scope.slackRequests))
    .toSorted((a, b) => b.updatedAt - a.updatedAt)
  const delivery = posts
    .flatMap((post) =>
      post.lastDelivery?.project === project
        ? [{ ...post.lastDelivery, id: post.id, title: post.title }]
        : [],
    )
    .sort((a, b) => b.checkedAt - a.checkedAt)[0]
  const graph = taskGraph(state.tasks)
  const tasks = scope.tasks.toSorted(
    (a, b) => Number(a.done) - Number(b.done) || b.createdAt - a.createdAt,
  )
  const unread = new Set(scope.unread?.map((item) => item.kind + ':' + item.id))
  const pending = questions.length || decisions.length
  return (
    <section className="workspace-page" aria-label={name + ' project'} data-project={project}>
      <div className="page-content">
        <header className="page-heading project-heading">
          <h1 className="flex items-center gap-2">
            <span className="project-icon">
              <FolderKanban />
            </span>
            {name}
          </h1>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              className="h-11"
              aria-label="Project settings"
              title="Project settings"
              onClick={() => show('settings')}
            >
              <Settings2 />
              <span className="project-settings-label">Project settings</span>
            </Button>
            <Button className="h-11" onClick={() => begin(coordinator, project)}>
              <SquarePen />
              Start project chat
            </Button>
          </div>
        </header>
        <button className="project-brief" onClick={() => show('settings')}>
          <span className="mb-1 flex items-center gap-2 text-sm font-semibold">
            Project brief <Pencil className="size-3.5" />
          </span>
          <span className="line-clamp-4 text-sm whitespace-pre-wrap">
            {profile?.brief || 'Add goals and terminology for this project’s chats.'}
          </span>
          <span className="mt-1 block text-xs text-muted-foreground">
            Personal memory is off in project chats. Agent access comes from your host.
          </span>
        </button>
        <div className="project-layout">
          <div>
            {!!pending && (
              <Group
                title="Needs you"
                action={
                  <button onClick={() => review(project)}>
                    Project inbox <ArrowUpRight />
                  </button>
                }
              >
                {questions.map((q) => (
                  <Row
                    key={q.id}
                    icon={Inbox}
                    title={q.workflow.title}
                    detail="Review brief or answer questions"
                    open={() => review(project)}
                  />
                ))}
                {decisions.map((item) => (
                  <Row
                    key={item.kind + item.value.id}
                    icon={Inbox}
                    title={decisionTitle(item)}
                    detail={
                      item.kind === 'mention'
                        ? 'Slack'
                        : item.kind === 'task'
                          ? 'Task report'
                          : 'Approval'
                    }
                    open={() => review(project, { kind: item.kind, id: item.value.id })}
                  />
                ))}
              </Group>
            )}
            {delivery && (
              <Group title="Last verified Slack delivery">
                <Row
                  icon={CheckCircle2}
                  title={delivery.title}
                  detail={'Posted ' + delivery.date + ' · View the original receipt'}
                  open={() => openBoard(delivery.id, delivery.entryId)}
                />
              </Group>
            )}
            <Group
              title="Project tasks"
              action={
                <button onClick={() => show('task')}>
                  <Plus /> Add task
                </button>
              }
            >
              {!tasks.length && (
                <p>Keep tasks here to include them in {name} chats with Piteser.</p>
              )}
              {tasks.map((task) => (
                <Row
                  key={task.id}
                  title={task.title}
                  icon={task.done ? CheckCircle2 : Circle}
                  detail={[
                    task.botName,
                    graph.blocked(task) && !task.done
                      ? 'Blocked by a dependency'
                      : task.done
                        ? 'Done'
                        : (task.work?.status ?? 'Ready'),
                    !task.project && 'Linked by specialist',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  open={() => openTask(task.id)}
                />
              ))}
            </Group>
            <Group
              title="Board"
              action={
                <button onClick={() => navigate('board', project)}>
                  Open Board <ArrowUpRight />
                </button>
              }
            >
              {posts.length === 0 && (
                <p>Start a discussion or delegate work to this project’s agents.</p>
              )}
              {posts.map((post) => (
                <Row
                  key={post.id}
                  icon={MessagesSquare}
                  title={post.title}
                  detail={[
                    unread.has('discussion:' + post.id) && 'Unread',
                    post.assignment?.status ??
                      (post.running ? 'In progress' : count(post.commentCount, 'comment')),
                    post.fromSlack && 'Slack',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  open={() => openBoard(post.id)}
                />
              ))}
            </Group>
            {direct.length > 0 && (
              <Group title="Chats">
                {direct.map((thread) => (
                  <Row
                    key={thread.id}
                    icon={MessageCircle}
                    title={thread.title}
                    detail={[
                      unread.has('thread:' + thread.id) && 'Unread',
                      thread.botName,
                      !thread.project && 'Linked by specialist',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    open={() => select(thread.id)}
                  />
                ))}
              </Group>
            )}
          </div>
          <div>
            <Group title="Team">
              <div className="project-team">
                {team.map((bot) => (
                  <button
                    type="button"
                    key={bot.id}
                    onClick={() => begin(bot.id, project)}
                    aria-label={'Start ' + name + ' chat with ' + botLabel(bot)}
                  >
                    <BotAvatar id={bot.id} name={bot.name} className="size-7 shrink-0" />
                    <span className="min-w-0">
                      <span className="block truncate">{botLabel(bot)}</span>
                      <span className="block text-xs text-muted-foreground">
                        {projectAccess(state, bot.id) ||
                          (bot.coordinator ? 'Coordinator' : 'Chat and reports')}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </Group>
            <Group
              title="Workflows"
              action={
                <button onClick={() => navigate('workflows', project)}>
                  Manage workflows <ArrowUpRight />
                </button>
              }
            >
              {jobs.map((job) => (
                <Row
                  key={job.id}
                  title={job.title}
                  icon={Workflow}
                  detail={job.finish}
                  open={() => navigate('workflows', project, job.id)}
                />
              ))}
              <Row
                icon={CalendarClock}
                title="Schedules"
                detail={
                  schedules.length
                    ? count(schedules.filter((job) => job.enabled).length, 'active schedule')
                    : 'Prepare a brief by time or event'
                }
                open={() => navigate('schedules', project)}
              />
              <Row
                icon={ListChecks}
                title="Review history"
                detail="Decisions, snoozes and completed work"
                open={() => review(project)}
              />
            </Group>
          </div>
        </div>
        {panel === 'settings' && (
          <Settings
            state={state}
            dispatch={dispatch}
            project={project}
            close={() => show(undefined)}
          />
        )}
        {panel === 'task' && (
          <AddTask
            state={state}
            dispatch={dispatch}
            project={project}
            close={() => show(undefined)}
          />
        )}
      </div>
    </section>
  )
}
