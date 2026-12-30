import { useContext, useState } from 'react'
import {
  ArrowRight,
  BookmarkPlus,
  CalendarCheck,
  CircleHelp,
  Plus,
  Workflow as WorkflowIcon,
} from 'lucide-react'
import { OperationsLink } from './operations-link.tsx'
import {
  botLabel,
  projectKey,
  projectNames,
  projectMembers,
  readyForReview,
  workflowDefinition,
  workflowDiscussionId,
  type Discussion,
  type ProjectKey,
  type Question,
  type Workflow,
  type Workspace,
} from '@piteser/core'
import { Button, Panel } from '@piteser/ui'
import { BotAvatar } from './bots.tsx'
import { WorkflowReview } from './delegation.tsx'
import { OpenBoard } from './handoff.tsx'
import type { Dispatch } from './tools.tsx'
import './workflows.css'

type Props = { state: Workspace; dispatch: Dispatch }
type Job = Extract<Workflow, { kind: 'research' }>
type Project = { project?: ProjectKey | undefined }
const field = 'field mt-1 h-11 text-foreground font-normal'
const area = 'field mt-1 py-2 text-foreground font-normal'

function Editor({
  state,
  dispatch,
  close,
  job,
  post,
  project,
  example,
}: Props &
  Project & {
    close: () => void
    job?: Job | undefined
    post?: Discussion
    example?: boolean
  }) {
  // Reusing a completed workflow should bring back the empty template,
  // never bake one run's answers into the instructions for the next.
  const template =
    job ??
    (post?.workflowId
      ? state.workflows?.find(
          (item) => item.id === post.workflowId && item.version === post.workflowVersion,
        )
      : undefined)
  const [title, name] = useState(
    job?.title ?? post?.title ?? (example ? 'Investigate and review' : ''),
  )
  const [brief, write] = useState(
    template?.brief ??
      (post?.workflowId ? '' : post?.body) ??
      (example
        ? 'Trace the reported behavior. Ask the reviewer to challenge the first finding.'
        : ''),
  )
  const [finish, setFinish] = useState(
    template?.finish ??
      (post || example
        ? 'State the strongest evidence, what remains uncertain and the next check.'
        : ''),
  )
  const [inputs, changeInputs] = useState(
    template?.inputs.join('\n') ?? (example ? 'What happened?\nWhat did you expect?' : ''),
  )
  const [scope, chooseScope] = useState(job ? job.project : (post?.project ?? project))
  const [ids, select] = useState(
    () =>
      job?.specialistIds ??
      post?.run?.delegation?.specialists.map((b) => b.id) ??
      (example ? ['planner', 'reviewer'].filter((id) => state.bots.some((b) => b.id === id)) : []),
  )
  const [busy, setBusy] = useState(false)
  const team = (scope ? projectMembers(scope, state.bots, state.projects) : state.bots).filter(
    (bot) => !bot.coordinator,
  )
  const missing = ids.filter((id) => !team.some((bot) => bot.id === id))
  const labels = inputs
    .split('\n')
    .map((v) => v.trim())
    .filter(Boolean)
  const parsed = workflowDefinition.safeParse({
    title,
    brief,
    finish,
    inputs: labels,
    specialistIds: ids,
    ...(scope ? { project: scope } : {}),
  })
  async function save() {
    if (!parsed.success || missing.length || busy) return
    setBusy(true)
    if (
      await dispatch(
        job
          ? { type: 'workflow.edit', id: job.id, expected: job.version, definition: parsed.data }
          : { type: 'workflow.create', definition: parsed.data },
      )
    )
      close()
    else setBusy(false)
  }
  return (
    <Panel title={job ? 'Edit workflow' : post ? 'Save as workflow' : 'New workflow'} close={close}>
      <form
        className="board-form flow-form"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        {post && (
          <p className="text-sm text-muted-foreground">
            Remove one-time details from the brief. Reports, files and approvals stay with the
            original run.
          </p>
        )}
        <div className="flow-name">
          <label className="section-label">
            Workflow name
            <input
              required
              className={field}
              value={title}
              maxLength={200}
              onChange={(e) => name(e.target.value)}
            />
          </label>
          <label className="section-label">
            Project
            <select
              className={field}
              value={scope ?? ''}
              onChange={(e) => chooseScope(projectKey.safeParse(e.target.value).data)}
            >
              <option value="">No project</option>
              {projectKey.options.map((id) => (
                <option key={id} value={id}>
                  {projectNames[id]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="section-label">
          Brief
          <textarea
            className={area}
            rows={3}
            value={brief}
            required
            maxLength={4000}
            onChange={(e) => write(e.target.value)}
            placeholder="What should the team investigate?"
          />
        </label>
        {brief.length > 4000 && <p role="alert">Shorten the reusable brief to 4,000 characters.</p>}
        <label className="section-label">
          Inputs to collect each run · one per line
          <textarea
            className={area}
            rows={2}
            value={inputs}
            onChange={(e) => changeInputs(e.target.value)}
            placeholder={'Release date\nExpected behavior'}
          />
        </label>
        {!parsed.success && parsed.error.issues.some((issue) => issue.path[0] === 'inputs') && (
          <p role="alert" className="text-sm text-destructive">
            Use up to six unique input names of 160 characters each.
          </p>
        )}
        <label className="section-label">
          Done when
          <textarea
            className={area}
            rows={2}
            value={finish}
            required
            maxLength={800}
            onChange={(e) => setFinish(e.target.value)}
            placeholder="Describe what a complete report includes."
          />
        </label>
        <fieldset>
          <legend className="section-label">Choose up to 3 specialists in working order</legend>
          {missing.length > 0 && (
            <Button
              type="button"
              variant="outline"
              onClick={() => select(ids.filter((id) => !missing.includes(id)))}
            >
              Remove unavailable specialists
            </Button>
          )}
          <div className="flow-team">
            {team.map((bot) => {
              const i = ids.indexOf(bot.id)
              return (
                <button
                  key={bot.id}
                  type="button"
                  aria-pressed={i >= 0}
                  disabled={i < 0 && ids.length >= 3}
                  className="flex min-h-11 items-center gap-2 border-b py-1 text-left text-sm disabled:opacity-50"
                  onClick={() =>
                    select(i >= 0 ? ids.filter((id) => id !== bot.id) : [...ids, bot.id])
                  }
                >
                  <BotAvatar id={bot.id} name={bot.name} className="size-7" />
                  {botLabel(bot)}
                  <span className="ml-auto grid size-6 shrink-0 place-items-center rounded-full border empty:bg-transparent bg-[var(--brand-surface)] text-xs font-semibold text-[var(--brand)]">
                    {i >= 0 && i + 1}
                  </span>
                </button>
              )
            })}
          </div>
          {!team.length && (
            <p className="py-2 text-sm text-muted-foreground">Add a specialist in Agents.</p>
          )}
        </fieldset>
        <p className="text-xs text-muted-foreground">
          Review the models and evidence before each run. Piteser summarizes the reports. Custom
          workflows never check live Slack history.
        </p>
        {job && state.questions?.some((q) => q.workflow.id === job.id) && (
          <p role="alert" className="text-sm text-[var(--warning)]">
            Saving will withdraw the pending brief and discard its answers.
          </p>
        )}
        <Button size="lg" type="submit" disabled={busy || !parsed.success || !!missing.length}>
          Save workflow
        </Button>
      </form>
    </Panel>
  )
}

export function SaveWorkflow({ post, ...props }: Props & { post: Discussion }) {
  const [open, show] = useState(false)
  if (
    post.run?.status !== 'completed' ||
    !post.run.delegation ||
    post.workflowId?.startsWith('delivery-')
  )
    return null
  return (
    <>
      <Button variant="ghost" className="mt-1 h-11" onClick={() => show(true)}>
        <BookmarkPlus /> Save as workflow
      </Button>
      {open && <Editor {...props} post={post} close={() => show(false)} />}
    </>
  )
}

export function Brief({
  job,
  questionId,
  state,
  dispatch,
  close,
}: Props & { job: Workflow; questionId?: string; close: () => void }) {
  const openBoard = useContext(OpenBoard)
  const current = state.questions?.find(
    (q) => q.workflow.id === job.id && (!questionId || q.id === questionId),
  )
  const [original] = useState(current)
  const [editing, edit] = useState(!current || !readyForReview(current))
  const [answers, set] = useState(() => current?.answers ?? job.inputs.map(() => ''))
  const [expected, expect] = useState(current?.version)
  const [busy, setBusy] = useState(false)
  const [confirm, ask] = useState(false)
  const complete = answers.every((answer) => answer.trim())
  function change(i: number, value: string) {
    const next = [...answers]
    next[i] = value
    if (job.kind === 'delivery' && i === 0) next[1] = ''
    set(next)
  }
  async function save() {
    setBusy(true)
    const ok = await dispatch(
      current && expected
        ? { type: 'question.answer', id: current.id, expected, answers }
        : { type: 'workflow.prepare', id: job.id, expected: job.version, answers },
    )
    if (ok && complete) edit(false)
    else if (ok) close()
    setBusy(false)
  }
  async function withdraw() {
    if (!current) return
    setBusy(true)
    if (await dispatch({ type: 'question.withdraw', id: current.id, expected: current.version }))
      close()
    else setBusy(false)
  }
  if (
    (questionId && current?.id !== questionId) ||
    (original && current?.id !== original.id) ||
    (!current && !editing) ||
    (editing && !busy && expected !== current?.version)
  )
    return (
      <Panel title="Brief changed" close={close}>
        <p>Check Inbox for the latest answers or result.</p>
      </Panel>
    )
  if (confirm)
    return (
      <Panel title="Withdraw brief?" close={() => ask(false)}>
        <p className="mb-4 text-sm">
          The pending brief and saved answers will be removed from your devices.
        </p>
        <Button variant="destructive" disabled={busy} onClick={() => void withdraw()}>
          Withdraw brief
        </Button>
      </Panel>
    )
  if (!editing && current)
    return (
      <WorkflowReview
        item={current}
        state={state}
        dispatch={dispatch}
        close={close}
        withdraw={() => ask(true)}
        edit={() => {
          set(current.answers)
          expect(current.version)
          edit(true)
        }}
        onStarted={(id) => openBoard?.(id)}
      />
    )
  const options =
    job.kind === 'delivery'
      ? [
          [...new Set(job.reports.map((r) => r.title))],
          [
            ...new Set(
              job.reports.filter((r) => r.title === answers[0]).map((r) => '#' + r.channel),
            ),
          ],
        ]
      : []
  return (
    <Panel title={job.title} close={close}>
      <form
        className="flow-form"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <p className="text-sm whitespace-pre-wrap">{job.brief}</p>
        {job.inputs.map((label, i) => (
          <label key={label} className="section-label">
            {label}
            {options[i] ? (
              <select
                className={field}
                value={answers[i]}
                disabled={busy || !options[i].length}
                onChange={(e) => change(i, e.target.value)}
              >
                <option value="">Choose {i === 0 ? 'a report' : 'a channel'}</option>
                {options[i].map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            ) : job.kind === 'delivery' ? (
              <input
                className={field}
                type="date"
                disabled={busy}
                value={answers[i]}
                onChange={(e) => change(i, e.target.value)}
              />
            ) : (
              <textarea
                className={area}
                rows={2}
                maxLength={600}
                value={answers[i]}
                disabled={busy}
                onChange={(e) => change(i, e.target.value)}
              />
            )}
          </label>
        ))}
        <p className="text-sm text-muted-foreground">
          <strong>Done when</strong> {job.finish}
        </p>
        <p className="text-xs text-muted-foreground">
          {current
            ? 'This brief expires ' + new Date(current.expiresAt).toLocaleString() + '.'
            : 'Save a draft in Inbox for seven days and answer on any paired device.'}{' '}
          Only your final review can start work.
        </p>
        <Button type="submit" size="lg" disabled={busy}>
          {complete ? 'Review brief and team' : 'Save for later in Inbox'} <ArrowRight />
        </Button>
        {current && (
          <Button type="button" variant="ghost" disabled={busy} onClick={() => ask(true)}>
            Withdraw brief
          </Button>
        )}
      </form>
    </Panel>
  )
}

export function QuestionRow({
  item,
  inline,
  ...props
}: Props & { item: Question; inline?: boolean }) {
  const [open, show] = useState(false)
  const label = item.workflow.inputs.find((_, i) => !item.answers[i])
  const action = label ? 'Answer · ' + label : 'Review brief and team'
  return (
    <>
      {inline ? (
        <button
          className="flex min-h-11 items-center gap-2 text-left text-sm font-medium text-[var(--brand)] hover:underline"
          onClick={() => show(true)}
        >
          <CircleHelp className="size-4 shrink-0" />
          <span className="sr-only">{item.workflow.title}</span>
          {action}
          <ArrowRight className="size-4 shrink-0" />
        </button>
      ) : (
        <button
          className="flex min-h-16 w-full items-center gap-3 py-3 text-left text-sm hover:text-[var(--brand)]"
          onClick={() => show(true)}
        >
          <CircleHelp className="size-5 shrink-0 text-[var(--brand)]" />
          <span className="min-w-0 flex-1">
            <span className="mb-1 block text-xs text-muted-foreground">
              {item.scheduleId ? 'Schedule' : item.threadId ? 'Private chat' : 'Workflow'}
              {item.workflow.project && ' · ' + projectNames[item.workflow.project]}
            </span>
            <strong>{item.workflow.title}</strong>
            <span className="mt-1 block text-xs text-muted-foreground">{action}</span>
          </span>
          <ArrowRight className="size-4 shrink-0" />
        </button>
      )}
      {open && (
        <Brief {...props} job={item.workflow} questionId={item.id} close={() => show(false)} />
      )}
    </>
  )
}

export function Questions({ questionId, ...props }: Props & { questionId?: string }) {
  const { state } = props
  const openBoard = useContext(OpenBoard)
  const items = state.questions?.filter((q) => !questionId || q.id === questionId)
  if (questionId && !items?.length) {
    const id = workflowDiscussionId(questionId)
    return state.discussions.some((post) => post.id === id) ? (
      <Button variant="outline" onClick={() => openBoard?.(id)}>
        Open on Board <ArrowRight />
      </Button>
    ) : (
      <p className="mt-2 text-xs text-muted-foreground">This brief is closed.</p>
    )
  }
  if (!items?.length) return null
  return (
    <section
      className="workflow-questions divide-y rounded-2xl border bg-background px-4"
      aria-label="Workflow questions"
    >
      {items.map((item) => (
        <QuestionRow key={item.id} item={item} {...props} />
      ))}
    </section>
  )
}

type Action =
  | { kind: 'create' | 'example' }
  | { kind: 'edit' | 'delete'; job: Job }
  | { kind: 'prepare'; job: Workflow }
export function Workflows({
  workflowId,
  project,
  ...props
}: Props & Project & { workflowId?: string | undefined }) {
  const { state, dispatch } = props
  const jobs = (state.workflows ?? []).filter((job) => !project || job.project === project)
  const [action, act] = useState<Action | undefined>(() => {
    const job = jobs.find((item) => item.id === workflowId)
    return job ? { kind: 'prepare', job } : undefined
  })
  const [busy, setBusy] = useState(false)
  const close = () => act(undefined)
  async function remove(job: Job) {
    setBusy(true)
    if (await dispatch({ type: 'workflow.delete', id: job.id, expected: job.version })) close()
    setBusy(false)
  }
  const openBoard = useContext(OpenBoard)
  return (
    <section className="workspace-page" aria-label="Workflows">
      <div className="page-content">
        <header className="page-heading">
          <h1>Workflows</h1>
          <Button className="h-11" onClick={() => act({ kind: 'create' })}>
            <Plus /> New workflow
          </Button>
        </header>
        <div className="flow-list">
          {!jobs.some((job) => job.kind === 'research') && (
            <article>
              <div>
                <h2>Investigate and review</h2>
                <p className="text-muted-foreground">
                  Ask one specialist to trace the cause and another to check the evidence.
                </p>
              </div>
              <Button
                className="h-11 justify-self-start"
                variant="outline"
                onClick={() => act({ kind: 'example' })}
              >
                Customize example
              </Button>
            </article>
          )}
          {jobs.map((job) => {
            const item = state.questions?.find((q) => q.workflow.id === job.id)
            const latest = state.discussions.find((p) => p.workflowId === job.id)
            const Icon = job.kind === 'delivery' ? CalendarCheck : WorkflowIcon
            return (
              <article key={job.id} className="flow-row">
                <div>
                  <div className="flow-title">
                    <h2>{job.title}</h2>
                    <span>
                      <Icon className="size-3.5" />
                      {job.project ? projectNames[job.project] : 'Private'}
                      {job.kind === 'delivery' && ' · Host approved'}
                    </span>
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-muted-foreground">{job.brief}</p>
                  <OperationsLink domain="automations" target={{ kind: 'workflow', id: job.id }}>
                    Run history
                  </OperationsLink>
                </div>
                <div>
                  <p>
                    {job.specialistIds
                      .map((id) => {
                        const bot = state.bots.find((b) => b.id === id)
                        return bot ? botLabel(bot) : 'Unavailable'
                      })
                      .join(' → ')}{' '}
                    → Piteser
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {job.inputs.length ? job.inputs.join(' · ') : 'No inputs required'}
                  </p>
                </div>
                <div className="flow-actions">
                  <Button
                    variant={item ? 'default' : 'outline'}
                    className="h-11"
                    onClick={() => act({ kind: 'prepare', job })}
                  >
                    {item ? 'Continue brief' : 'Use workflow'} <ArrowRight />
                  </Button>
                  <div>
                    {job.kind === 'research' && (
                      <>
                        <Button
                          variant="ghost"
                          className="h-11"
                          onClick={() => act({ kind: 'edit', job })}
                        >
                          Edit
                        </Button>
                        <Button
                          variant="ghost"
                          className="h-11"
                          onClick={() => act({ kind: 'delete', job })}
                        >
                          Delete
                        </Button>
                      </>
                    )}
                    {latest && (
                      <Button
                        variant="ghost"
                        className="h-11"
                        onClick={() => openBoard?.(latest.id)}
                      >
                        Last run
                      </Button>
                    )}
                  </div>
                </div>
              </article>
            )
          })}
          {!jobs.some((job) => job.kind === 'delivery') &&
            (!project || project === 'cashmine' || project === 'fillx') && (
              <p className="flex items-start gap-2 py-2 text-sm leading-relaxed text-muted-foreground">
                <CalendarCheck className="mt-0.5 size-4 shrink-0" />
                Weekly delivery checks need an approved Slack report and project specialist on this
                host.
              </p>
            )}
        </div>
      </div>
      {(action?.kind === 'create' || action?.kind === 'example' || action?.kind === 'edit') && (
        <Editor
          {...props}
          close={close}
          job={action.kind === 'edit' ? action.job : undefined}
          project={project}
          example={action.kind === 'example'}
        />
      )}
      {action?.kind === 'prepare' && <Brief {...props} job={action.job} close={close} />}
      {action?.kind === 'delete' && (
        <Panel title="Delete workflow?" close={close}>
          <p className="mb-4 text-sm">
            Remove “{action.job.title}” and its pending brief. Existing Board reports stay private.
          </p>
          <Button variant="destructive" disabled={busy} onClick={() => void remove(action.job)}>
            Delete workflow
          </Button>
        </Panel>
      )}
    </section>
  )
}
