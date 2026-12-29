import { useState } from 'react'
import { ArrowRight, ChevronDown, GitBranch, Sparkles } from 'lucide-react'
import {
  botLabel,
  projectMembers,
  type ProjectKey,
  workflowBrief,
  workflowDiscussionId,
  type Question,
  specialistProject,
  suggestSpecialists,
  type Bot,
  type BoardComment,
  type Discussion,
  type PatchWorkspace,
  type PatchFeedback,
  type Workspace,
} from '@piteser/core'
import { Button, cn, Panel } from '@piteser/ui'
import { liveChecks } from './agent-access.ts'
import { available, BotAvatar, route } from './bots.tsx'
import type { Dispatch } from './tools.tsx'

type Props = {
  state: Workspace
  dispatch: Dispatch
  close: () => void
  ownerComment?: BoardComment | undefined
} & (
  | { post: Discussion; draft?: never; onStarted?: never }
  | {
      post?: never
      draft: {
        id?: string
        feedback?: PatchFeedback
        title: string
        body: string
        specialistIds?: string[]
        project?: ProjectKey | undefined
      }
      onStarted: (id: string) => void
    }
)

function Access({
  state,
  bot,
  mixed,
  cloudWatch,
}: {
  state: Workspace
  bot: Bot
  mixed: boolean
  cloudWatch: boolean
}) {
  const scope = state.specialistScopes?.[bot.id]
  if (!scope) return null
  const { repos, aws } = scope
  return (
    <span className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
      <GitBranch className="size-3 shrink-0" />
      <span className="wrap-anywhere">
        {repos[0] ?? 'No repository'}
        {repos.length > 1 && ' +' + (repos.length - 1)}
        {aws && cloudWatch && (mixed ? ' · AWS off for mixed teams' : ' · AWS read-only')}
      </span>
    </span>
  )
}

export function Delegation({
  state,
  dispatch,
  close,
  post,
  draft,
  onStarted,
  ownerComment,
}: Props) {
  const [title, setTitle] = useState((draft ?? post).title)
  const [body, setBody] = useState((draft ?? post).body)
  const [id] = useState(() => post?.id ?? draft?.id ?? crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  // A roster change on another device must not silently redirect an open handoff.
  // Submit the reviewed snapshots for verification by the coordinator.
  const project = draft?.project ?? post?.project
  const [bots] = useState(() =>
    project ? projectMembers(project, state.bots, state.projects) : state.bots,
  )
  const [scopes] = useState(state.specialistScopes)
  const coordinator = bots.find((bot) => bot.coordinator)
  const roster = bots.filter((bot) => !bot.coordinator)
  const online = roster.filter((bot) => available(state, bot))
  const fromIds = (ids: string[]) =>
    Array.from(new Set(ids)).flatMap((id) => online.filter((bot) => bot.id === id))
  const suggested = draft?.specialistIds
    ? fromIds(draft.specialistIds)
    : suggestSpecialists(online, title + '\n' + body)
  const ordered = [...suggested, ...roster.filter((bot) => !suggested.some((s) => s.id === bot.id))]
  // Preserve the reviewed team order on retries. A missing specialist is
  // never replaced automatically with someone from a different project.
  const [choice, choose] = useState<Bot[] | null>(() =>
    post?.run?.delegation
      ? fromIds(post.run.delegation.specialists.map((member) => member.id))
      : null,
  )
  // Freeze the reviewed team, including its order, even if another model comes online.
  const [review, setReview] = useState(false)
  const [approval, approve] = useState<{ workspace: PatchWorkspace; team: Bot[] }>()
  const workspace = approval?.workspace
  const specialists = approval?.team ?? choice ?? suggested
  const mixed = new Set(specialists.map((bot) => specialistProject(bot.id))).size > 1
  const first = specialists[0]
  const engineer =
    !mixed && first?.id.endsWith('-engineer') && specialistProject(first.id) ? first : undefined
  const privateResearch = !!ownerComment || !!post?.fromSlack
  const maintainer = specialists.find((bot) => bot.id === 'cashmine-maintainer')
  const scope = maintainer && scopes?.[maintainer.id]
  const slackChecks =
    post?.fromSlack &&
    scope?.privateResearch &&
    state.slackRequests?.some(
      (request) =>
        'brief-' + request.id === post.id &&
        request.status === 'pending' &&
        request.intent === 'investigate' &&
        !request.deciding,
    )
  const checks =
    scope && !mixed && !workspace && (!post?.fromSlack || slackChecks) ? liveChecks(scope) : ''
  const sources = !ownerComment && engineer ? scopes?.[engineer.id]?.workspaces : undefined
  function changeTeam(team: Bot[] | null) {
    approve(undefined)
    setReview(false)
    choose(team)
  }
  const invalid =
    busy ||
    !title.trim() ||
    !body.trim() ||
    title.length > 200 ||
    body.length > 12000 ||
    post?.running ||
    !coordinator ||
    !available(state, coordinator) ||
    !specialists.length ||
    specialists.length > 3 ||
    (workspace && !sources?.includes(workspace)) ||
    specialists.some((bot) => !available(state, bot))

  async function start() {
    if (invalid || !coordinator) return
    setBusy(true)
    const ok = await dispatch({
      type: 'discussion.delegate',
      id,
      ...(draft?.feedback ? { feedback: draft.feedback } : {}),
      specialists,
      coordinator,
      ...(ownerComment ? { ownerCommentId: ownerComment.id } : {}),
      ...(workspace ? { workspace } : {}),
      ...(workspace && post ? { reviewedBrief: { title, body } } : {}),
      ...(post ? {} : { create: { title, body, ...(project ? { project } : {}) } }),
    })
    if (ok) {
      close()
      onStarted?.(id)
    } else {
      approve(undefined)
      setBusy(false)
    }
  }

  return (
    <Panel title="Delegate work" close={close}>
      {draft?.feedback && (
        <p className="mb-3 text-sm text-muted-foreground">
          Review the copied comment, file reference and recipients. Starting a new delegation shares
          the edited brief. Files require a new approval.
        </p>
      )}
      {post ? (
        <div className="border-l-2 pl-3">
          <p className="line-clamp-2 font-medium">{title}</p>
          <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{body}</p>
        </div>
      ) : (
        <div className="board-form grid gap-2" onChange={() => approve(undefined)}>
          <label className="section-label">
            Title
            <input
              className="field mt-1 h-11 text-foreground"
              placeholder="What needs doing?"
              maxLength={200}
              value={title}
              readOnly={busy}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="section-label">
            Brief
            <textarea
              className="field mt-1 resize-y py-2 font-normal text-foreground"
              placeholder="Include the project, goal and constraints…"
              rows={3}
              maxLength={12000}
              value={body}
              readOnly={busy}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
        </div>
      )}
      {ownerComment && (
        <div className="mt-3 rounded-xl bg-secondary p-3 text-sm">
          <p className="font-medium">Include your comment in this research</p>
          <p className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap wrap-anywhere" dir="auto">
            {ownerComment.body}
          </p>
        </div>
      )}
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        Each agent sees the brief and reports from its project. Piteser
        {coordinator && ' (' + route(state, coordinator) + ')'} summarizes all reports on the Board.
        Board attachments and other comments stay private.
        {checks &&
          maintainer &&
          ` For related questions, ${botLabel(maintainer)} can check ${checks}. Its model receives read-only results.`}
        {privateResearch &&
          !workspace &&
          !checks &&
          !(slackChecks && scope?.aws && !mixed) &&
          ' Research uses repository snapshots only.'}
        {post?.fromSlack && !workspace && ' You review any Slack reply.'}
        {!privateResearch &&
          state.slackVerificationEnabled &&
          !mixed &&
          first &&
          specialistProject(first.id) &&
          /#|\bslack\b/i.test(title + '\n' + body) &&
          ' For approved Slack reports, include the title, #channel and date. Agents see the delivery result only.'}
      </p>
      {engineer && !!sources?.length && (
        <div className="mt-2 border-y">
          <button
            type="button"
            className="flex min-h-11 w-full items-center gap-2 text-left text-sm font-medium"
            aria-label="Review private patch"
            aria-expanded={review}
            disabled={busy}
            onClick={() => {
              approve(undefined)
              setReview(!review)
            }}
          >
            <GitBranch className="size-4 shrink-0" />
            Review private patch
            <span className="ml-auto text-xs text-muted-foreground">
              {workspace ? 'Allowed' : 'Optional'}
            </span>
            <ChevronDown className={cn('size-4 shrink-0', review && 'rotate-180')} />
          </button>
          {review && (
            <fieldset disabled={busy} className="min-w-0 space-y-2 pb-3">
              <legend className="sr-only">Private patch · optional</legend>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Share the selected files’ contents with {botLabel(engineer)} (
                {route(state, engineer)}) for a private draft. Test files with credential markers
                stay on the host. Node tests run offline. Nothing is published.
              </p>
              {sources.map((source, index) => (
                <div key={index} className="rounded-xl border px-3 pt-2 text-xs">
                  <div id={'patch-source-' + index} className="space-y-1 wrap-anywhere">
                    <p className="text-sm font-medium">{source.repo}</p>
                    <p>
                      Commit <code>{source.sha}</code>
                    </p>
                    <p>
                      Root <code>{source.root || '/'}</code>
                    </p>
                    <ul className="font-mono text-muted-foreground">
                      {source.files.map((file) => (
                        <li key={file}>{file}</li>
                      ))}
                    </ul>
                  </div>
                  <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
                    <input
                      type="checkbox"
                      className="size-5 shrink-0 accent-primary"
                      aria-describedby={'patch-source-' + index}
                      checked={workspace === source}
                      onChange={(event) =>
                        approve(
                          event.target.checked
                            ? { workspace: source, team: specialists }
                            : undefined,
                        )
                      }
                    />
                    Allow these files for this run
                  </label>
                </div>
              ))}
            </fieldset>
          )}
        </div>
      )}
      <div className="mt-1 flex min-h-11 items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Team · {specialists.length} of 3</h3>
        {choice && !!suggested.length ? (
          <Button
            variant="ghost"
            className="h-11 px-1 text-xs has-[>svg]:px-1"
            onClick={() => changeTeam(null)}
            disabled={busy}
          >
            <Sparkles className="size-3.5" /> Use Piteser’s picks
          </Button>
        ) : (
          !!suggested.length && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Sparkles className="size-3.5" /> Piteser’s picks
            </span>
          )
        )}
      </div>
      {draft?.specialistIds && suggested.length < draft.specialistIds.length && (
        <p className="mb-2 text-sm text-muted-foreground" role="status">
          Some suggested agents are unavailable. Review the team before starting.
        </p>
      )}
      <div className="divide-y border-y" role="group" aria-label="Specialists">
        {ordered.map((bot) => {
          const index = specialists.findIndex((member) => member.id === bot.id)
          const selected = index !== -1
          const connected = available(state, bot)
          return (
            <button
              key={bot.id}
              type="button"
              className="flex min-h-14 w-full items-center gap-3 py-2 text-left hover:bg-accent disabled:opacity-50"
              aria-label={botLabel(bot)}
              aria-describedby={'access-' + bot.id}
              aria-pressed={selected}
              disabled={busy || (!selected && (!connected || specialists.length >= 3))}
              onClick={() =>
                changeTeam(
                  selected
                    ? specialists.filter((member) => member.id !== bot.id)
                    : [...specialists, bot],
                )
              }
            >
              <BotAvatar id={bot.id} name={bot.name} className="size-8 text-sm" />
              <span className="min-w-0 flex-1 wrap-anywhere">
                <span className="block text-sm font-medium">{botLabel(bot)}</span>
                <span id={'access-' + bot.id} className="block text-xs text-muted-foreground">
                  {connected ? route(state, bot) : 'Model unavailable'}
                  <Access
                    state={state}
                    bot={bot}
                    mixed={mixed && selected}
                    cloudWatch={
                      !privateResearch || (!!slackChecks && bot.id === 'cashmine-maintainer')
                    }
                  />
                </span>
              </span>
              <span
                aria-hidden="true"
                className={cn(
                  'grid size-5 shrink-0 place-items-center rounded-full border text-xs font-medium',
                  selected && 'border-primary bg-primary text-primary-foreground',
                )}
              >
                {selected && index + 1}
              </span>
            </button>
          )
        })}
        {!roster.length && (
          <p className="py-3 text-sm text-muted-foreground">Add a specialist in Agents.</p>
        )}
      </div>
      <div className="invite-start sticky bottom-0 bg-background pt-2">
        {(!coordinator || !available(state, coordinator)) && (
          <p role="alert" className="mb-2 text-sm text-destructive">
            Choose an available model for Piteser in Agents.
          </p>
        )}
        {post?.running && <p role="status">This post is already running.</p>}
        <Button
          size="lg"
          className="w-full"
          disabled={invalid}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => void start()}
        >
          {workspace ? 'Start patch and tests' : 'Start delegation'} <ArrowRight />
        </Button>
      </div>
    </Panel>
  )
}

// Workflow selection stays fixed throughout review. A new review is required
// for a new recipient, model, role, repository set or saved answer.
export function WorkflowReview({
  state,
  dispatch,
  item,
  close,
  edit,
  onStarted,
  withdraw,
}: {
  state: Workspace
  dispatch: Dispatch
  item: Question
  close: () => void
  edit: () => void
  withdraw: () => void
  onStarted: (id: string) => void
}) {
  const [review] = useState(() => ({ item, bots: state.bots, scopes: state.specialistScopes }))
  const [busy, setBusy] = useState(false)
  const { workflow: job, answers } = review.item
  const reviewedBrief = workflowBrief(review.item)
  const specialists = job.specialistIds.flatMap((id) =>
    review.bots.filter((b) => b.id === id && !b.coordinator),
  )
  const coordinator = review.bots.find((b) => b.coordinator)
  const team = coordinator ? [...specialists, coordinator] : specialists
  const repositories = specialists.map((bot) => review.scopes?.[bot.id]?.repos ?? [])
  const report =
    job.kind === 'delivery' &&
    job.reports.find((r) => r.title === answers[0] && '#' + r.channel === answers[1])
  const invalid =
    item.version !== review.item.version ||
    (job.project &&
      projectMembers(job.project, specialists, state.projects).length !== specialists.length) ||
    specialists.length !== job.specialistIds.length ||
    !coordinator ||
    team.some(
      (b) =>
        !available(state, b) ||
        !state.bots.some(
          (bot) =>
            b.id === bot.id &&
            b.role === bot.role &&
            b.name === bot.name &&
            b.model === bot.model &&
            b.provider === bot.provider,
        ),
    )

  async function run() {
    if (invalid || !coordinator) return
    setBusy(true)
    const ok = await dispatch({
      type: 'workflow.start',
      id: item.id,
      expected: review.item.version,
      reviewedBrief,
      coordinator,
      specialists,
      repositories,
    })
    if (ok) {
      close()
      onStarted(workflowDiscussionId(item.id))
    } else setBusy(false)
  }
  return (
    <Panel title="Review private brief" close={close}>
      <h3 className="font-semibold">{reviewedBrief.title}</h3>
      <p className="mt-2 text-sm leading-relaxed whitespace-pre-wrap">{reviewedBrief.body}</p>
      <div className="my-4 divide-y border-y">
        {team.map((bot, i) => (
          <details key={bot.id} className="py-2">
            <summary className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
              <BotAvatar id={bot.id} name={bot.name} className="size-8" />
              <span className="min-w-0 flex-1">
                <strong>
                  {bot.coordinator ? 'Summary' : i + 1} · {botLabel(bot)}
                </strong>
                <span className="block text-xs text-muted-foreground">{route(state, bot)}</span>
                {!!repositories[i]?.length && (
                  <span className="block text-xs text-muted-foreground">
                    Read-only · {repositories[i]!.join(', ')}
                  </span>
                )}
              </span>
              <ChevronDown className="size-4" />
            </summary>
            <p className="pt-2 text-sm text-muted-foreground">{bot.role}</p>
          </details>
        ))}
      </div>
      <p className="text-sm leading-relaxed text-muted-foreground">
        Specialists see this brief, their project evidence and prior reports from their project.
        Piteser summarizes all reports. No AWS access, patching or sending.
      </p>
      {report && (
        <p className="mt-2 rounded-xl bg-secondary p-3 text-sm">
          Allow one Slack delivery check for #{report.channel} on {answers[2]} at UTC
          {report.offsetMinutes >= 0 ? '+' : '−'}
          {Math.floor(Math.abs(report.offsetMinutes) / 60)}:
          {String(Math.abs(report.offsetMinutes) % 60).padStart(2, '0')}.
          {report.period && ' Match the previous Monday–Sunday period.'} Only the result is shared
          with the team.
        </p>
      )}
      {invalid && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          The brief or team changed, or a model is unavailable. Review it again before starting.
        </p>
      )}
      <div className="mt-2 flex flex-wrap justify-between gap-1">
        {answers.length > 0 && (
          <Button variant="ghost" disabled={busy} onClick={edit}>
            Edit answers
          </Button>
        )}
        <Button variant="ghost" disabled={busy} onClick={withdraw}>
          Withdraw brief
        </Button>
      </div>
      <div className="invite-start sticky bottom-0 bg-background pt-2">
        <Button size="lg" className="w-full" disabled={busy || invalid} onClick={() => void run()}>
          {report ? 'Check Slack and start review' : 'Start private delegation'} <ArrowRight />
        </Button>
      </div>
    </Panel>
  )
}
