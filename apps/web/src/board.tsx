import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  AtSign,
  ChartNoAxesColumn,
  Clock3,
  LoaderCircle,
  MessageCircle,
  MessagesSquare,
  Plus,
  Reply,
  Square,
  Trash2,
  UserRound,
  UsersRound,
} from 'lucide-react'
import { OperationsLink } from './operations-link.tsx'
import {
  type ProjectKey,
  projectNames,
  type BoardComment,
  type Bot,
  type Discussion,
  type DiscussionRun,
  type DiscussionSummary,
  type Vote,
  type Workspace,
} from '@piteser/core'
import { Button, cn, Panel } from '@piteser/ui'
import { api } from './api.ts'
import { discussionProject, ProjectFilter } from './project-filter.tsx'
import { useRevealEntry, useVisibleResult, type BoardTarget } from './continuity.tsx'
import { Attachments, FileButton, SelectedFiles, useFiles } from './attachments.tsx'
import { Delegation } from './delegation.tsx'
import { SaveWorkflow } from './workflows.tsx'
import { discardUploads } from './file-transfer.ts'
import { Invite, Person, participantId } from './invite.tsx'
import { displayBrief, mentionText } from './mention.ts'
import { MentionBody } from './mention-body.tsx'
import type { PatchDraft } from './patch-review.tsx'
import { commentText } from './comment-text.ts'
import CommentBody from './comment-body.tsx'
import type { Dispatch } from './tools.tsx'
import './board.css'

type Props = { state: Workspace; dispatch: Dispatch; jump?: BoardTarget | undefined }
type Action =
  | { kind: 'reply' | 'invite' | 'delegate'; parent?: BoardComment }
  | { kind: 'delete' }
  | { kind: 'feedback'; draft: PatchDraft }
const orders = [
  {
    label: 'Active',
    icon: Activity,
    compare: (a: DiscussionSummary, b: DiscussionSummary) =>
      Number(b.running) - Number(a.running) || b.updatedAt - a.updatedAt,
  },
  {
    label: 'New',
    icon: Clock3,
    compare: (a: DiscussionSummary, b: DiscussionSummary) => b.createdAt - a.createdAt,
  },
  {
    label: 'Top',
    icon: ChartNoAxesColumn,
    compare: (a: DiscussionSummary, b: DiscussionSummary) =>
      b.vote - a.vote || b.commentCount - a.commentCount || b.updatedAt - a.updatedAt,
  },
]

function Byline({
  agentId,
  at,
  author,
  fromSlack,
}: {
  agentId?: string | undefined
  at: number
  author?: BoardComment['author']
  fromSlack?: boolean | undefined
}) {
  const date = new Date(at)
  const Icon = fromSlack ? AtSign : UserRound
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      {author ? (
        <Person id={agentId} name={author.name} />
      ) : (
        <span
          className={cn(
            'grid size-7 shrink-0 place-items-center rounded-lg',
            fromSlack ? 'bg-violet-500/10 text-violet-700 dark:text-violet-300' : 'bg-secondary',
          )}
        >
          <Icon className="size-4" />
        </span>
      )}
      <div className="min-w-0">
        <span className="text-sm font-semibold text-foreground">
          {author?.name ?? (fromSlack ? 'Slack mention' : 'You')}
        </span>
        <time
          className="ml-2 inline-block"
          title={date.toLocaleString()}
          dateTime={date.toISOString()}
        >
          {date.toLocaleDateString([], {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          })}
        </time>
        {author && (
          <div>
            {author.provider} · {author.model}
          </div>
        )}
      </div>
    </div>
  )
}

function Votes({
  post,
  comment,
  dispatch,
}: {
  post: DiscussionSummary
  comment?: BoardComment
  dispatch: Dispatch
}) {
  const score = (comment ?? post).vote
  const [pending, setPending] = useState(false)
  async function vote(value: Vote) {
    setPending(true)
    await dispatch({
      type: 'discussion.vote',
      id: post.id,
      ...(comment ? { commentId: comment.id } : {}),
      value: score === value ? 0 : value,
    })
    setPending(false)
  }
  function arrow(direction: 1 | -1) {
    const up = direction === 1
    const Icon = up ? ArrowUp : ArrowDown
    return (
      <Button
        variant="ghost"
        size="icon"
        className="size-10"
        disabled={pending}
        aria-label={(up ? 'Upvote ' : 'Downvote ') + (comment ? 'comment' : 'post')}
        aria-pressed={score === direction}
        onClick={() => void vote(direction)}
      >
        <Icon className="size-[18px]" strokeWidth={2.3} />
      </Button>
    )
  }
  return (
    <div
      className={cn(
        'inline-flex items-center rounded-full bg-secondary text-sm font-semibold tabular-nums',
        score === 1 && 'bg-orange-500/10 text-orange-700 dark:text-orange-300',
        score === -1 && 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300',
      )}
    >
      {arrow(1)}
      <span className="min-w-4 text-center">{score}</span>
      {arrow(-1)}
    </div>
  )
}

function Write({
  project,
  dispatch,
  post,
  parent,
  close,
  created,
}: {
  dispatch: Dispatch
  project?: ProjectKey | undefined
  post?: Discussion
  parent?: BoardComment | undefined
  close: () => void
  created?: (id: string) => void
}) {
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const files = useFiles('board')
  const disabled = busy || (!body.trim() && !files.files.length) || (!post && !title.trim())
  async function send() {
    if (disabled) return
    setBusy(true)
    const id = post?.id ?? crypto.randomUUID()
    const staged = files.files.length ? await files.upload() : []
    if (!staged) {
      setBusy(false)
      return
    }
    const attachments = staged.length ? { attachmentIds: staged.map((item) => item.id) } : {}
    const ok = await dispatch(
      post
        ? {
            type: 'discussion.comment',
            id,
            body,
            ...attachments,
            ...(parent ? { parentId: parent.id } : {}),
          }
        : {
            type: 'discussion.create',
            id,
            title,
            body,
            ...(project ? { project } : {}),
            ...attachments,
          },
    )
    if (ok) {
      close()
      created?.(id)
    } else {
      void discardUploads(staged)
      setBusy(false)
    }
  }
  return (
    <Panel title={post ? (parent ? 'Reply to comment' : 'Add comment') : 'New post'} close={close}>
      <form
        className="board-form grid gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        {post ? (
          <blockquote className="line-clamp-2 border-l-2 pl-3 text-sm text-muted-foreground">
            {(parent && commentText(parent)) || parent?.attachments?.[0]?.name || post.title}
          </blockquote>
        ) : (
          <label className="section-label">
            Title
            <input
              className="field mt-1.5 h-12 font-medium text-foreground"
              maxLength={200}
              readOnly={busy}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="What’s on your mind?"
              required
            />
          </label>
        )}
        <label className="section-label">
          {post ? 'Comment' : 'Post body'}
          <textarea
            className="field mt-1.5 resize-y py-3 font-normal text-foreground"
            rows={post ? 4 : 6}
            maxLength={post ? 8000 : 12000}
            readOnly={busy}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={post ? 'Share your thoughts…' : 'Add context for the discussion…'}
            required={!files.files.length}
          />
        </label>
        <SelectedFiles draft={files} disabled={busy} />
        <FileButton draft={files} disabled={busy} expanded />
        <Button
          size="lg"
          type="submit"
          disabled={disabled}
          onPointerDown={(e) => e.preventDefault()}
        >
          {post ? (parent ? 'Post reply' : 'Post comment') : 'Publish post'}
        </Button>
      </form>
    </Panel>
  )
}

function progressLabel(run: DiscussionRun, stopping: boolean) {
  const action = run.delegation ? 'Delegation' : 'Discussion'
  if (stopping) return 'Stopping ' + action.toLowerCase() + '…'
  switch (run.status) {
    case 'completed':
      return run.delegation ? 'Summary ready' : 'Discussion complete'
    case 'cancelled':
      return action + ' stopped'
    case 'failed':
      return action + ' failed'
    default: {
      const next = run.participants[run.completed % run.participants.length]!
      if (!run.delegation) return next.name + ' is replying…'
      return run.completed === run.total - 1
        ? 'Piteser is summarizing…'
        : next.name + ' is working…'
    }
  }
}

function Progress({
  run,
  bots,
  id,
  dispatch,
  again,
}: {
  run: DiscussionRun
  bots: Bot[]
  id: string
  dispatch: Dispatch
  again: () => void
}) {
  const [busy, setBusy] = useState(false)
  const live = run.status === 'running' || run.status === 'stopping'
  const stopping = run.status === 'stopping' || busy
  const next = run.participants[run.completed % run.participants.length]!
  const delegated = !!run.delegation
  const member = run.delegation?.specialists[run.completed] ?? run.delegation?.coordinator
  const summary = delegated && run.status === 'completed'
  async function stop() {
    setBusy(true)
    await dispatch({ type: 'discussion.stop', id })
    setBusy(false)
  }
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      {live && (
        <Person
          id={member?.id ?? participantId(next, bots)}
          name={next.name}
          size="size-8 animate-pulse"
        />
      )}
      <div
        className="min-w-0 flex-1 text-sm"
        role="status"
        data-result={run.status === 'failed' ? run.id : undefined}
        tabIndex={run.status === 'failed' ? -1 : undefined}
      >
        <p className="font-medium">{progressLabel(run, stopping)}</p>
        <p className="text-xs text-muted-foreground">
          {run.completed} of {run.total} {delegated ? 'steps' : 'replies'}
        </p>
        {run.error && <p className="mt-1 text-destructive">{run.error}</p>}
      </div>
      {live ? (
        <Button
          variant="outline"
          className="rounded-full"
          disabled={stopping}
          aria-label={delegated ? 'Stop delegation' : 'Stop discussion'}
          onClick={() => void stop()}
        >
          <Square className="size-3 fill-current" />
          Stop
        </Button>
      ) : summary ? (
        <Button
          variant="outline"
          className="rounded-full"
          onClick={() => {
            const comment = document.getElementById('summary-' + run.id)
            comment?.focus({ preventScroll: true })
            comment?.scrollIntoView({ block: 'start' })
          }}
        >
          View summary
        </Button>
      ) : (
        <Button variant="outline" className="rounded-full" onClick={again}>
          {run.status === 'completed' ? 'Continue' : 'Restart'}
        </Button>
      )}
    </div>
  )
}

function Comments({
  bots,
  post,
  dispatch,
  act,
}: {
  bots: Bot[]
  post: Discussion
  dispatch: Dispatch
  act: (action: Action) => void
}) {
  const team = post.run?.delegation
  const participants = team ? [...team.specialists, team.coordinator] : bots
  const replies = Map.groupBy(post.comments, (comment) => comment.parentId)
  function branch(parent?: BoardComment): React.ReactNode {
    const children = replies.get(parent?.id)
    if (!children) return null
    return (
      <ol
        className="board-branch"
        aria-label={parent ? 'Replies to ' + (parent.author?.name ?? 'you') : 'Comments'}
      >
        {children.map((comment) => (
          <li key={comment.id}>
            <article
              id={comment.boardRole === 'coordinator' ? 'summary-' + comment.runId : undefined}
              tabIndex={comment.boardRole === 'coordinator' ? -1 : undefined}
              className="space-y-1 py-1.5"
              aria-label={'Comment by ' + (comment.author?.name ?? 'you')}
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Byline
                  agentId={
                    comment.author &&
                    participantId(
                      comment.author,
                      comment.runId === post.run?.id ? participants : bots,
                    )
                  }
                  at={comment.createdAt}
                  author={comment.author}
                />
                {comment.boardRole && (
                  <div className="text-xs font-medium text-indigo-700 dark:text-indigo-300">
                    {comment.boardRole === 'coordinator' ? 'Summary' : 'Specialist report'}
                  </div>
                )}
              </div>
              <div
                data-result={comment.id}
                tabIndex={-1}
                className="scroll-mt-3 rounded-lg focus:ring-2 focus:ring-indigo-500/60"
              >
                <CommentBody
                  comment={comment}
                  post={post}
                  actions={{
                    post,
                    comment,
                    dispatch,
                    stage: (draft) => act({ kind: 'feedback', draft }),
                  }}
                />
              </div>
              <Attachments items={comment.attachments} />
              <div className="board-actions">
                <Votes post={post} comment={comment} dispatch={dispatch} />
                <Button variant="ghost" onClick={() => act({ kind: 'reply', parent: comment })}>
                  <Reply />
                  Reply
                </Button>
                {!comment.author && !comment.attachments && !!comment.body && !!post.body && (
                  <Button
                    variant="ghost"
                    disabled={post.running}
                    aria-label="Research with this comment"
                    onClick={() => act({ kind: 'delegate', parent: comment })}
                  >
                    <UsersRound />
                    Research
                  </Button>
                )}
                {!comment.boardRole && (
                  <Button
                    variant="ghost"
                    disabled={post.running}
                    aria-label="Ask agents to reply"
                    onClick={() => act({ kind: 'invite', parent: comment })}
                  >
                    <MessagesSquare />
                    Agents
                  </Button>
                )}
              </div>
            </article>
            {branch(comment)}
          </li>
        ))}
      </ol>
    )
  }
  return branch()
}

function Detail({
  state,
  dispatch,
  id,
  back,
  jump,
  select,
}: Props & { id: string; back: () => void; select: (id: string) => void }) {
  const [action, act] = useState<Action>()
  const [deleting, setDeleting] = useState(false)
  const query = useQuery({ queryKey: ['discussion', id], queryFn: () => api.discussion(id) })
  const post = query.data
  const pane = useRef<HTMLDivElement>(null)
  const unread = state.unread?.find((m) => m.kind === 'discussion' && m.id === id)
  const ready = (entryId?: string) =>
    !!entryId &&
    ((post?.run?.status === 'failed' && post.run.id === entryId) ||
      !!post?.comments.some((comment) => comment.id === entryId))
  useVisibleResult(pane, unread, ready(unread?.entryId))
  useRevealEntry(pane, jump?.id === id ? jump : undefined, ready(jump?.entryId))
  const display = post && displayBrief(post, state.slackRequests)
  const original =
    post &&
    state.slackRequests?.find(
      (item) =>
        'brief-' + item.id === post.id &&
        item.text.includes('<@') &&
        (item.text === post.body || mentionText(item) === post.body),
    )
  const close = () => act(undefined)
  async function remove() {
    setDeleting(true)
    if (await dispatch({ type: 'discussion.delete', id })) back()
    else setDeleting(false)
  }
  function continueRun() {
    const run = post?.run
    if (run?.delegation) {
      const parent = post?.comments.find((c) => c.id === run.parentId)
      return act({ kind: 'delegate', ...(parent ? { parent } : {}) })
    }
    const parent =
      post?.comments.findLast((c) => c.runId === run?.id) ??
      post?.comments.find((c) => c.id === run?.parentId)
    act({ kind: 'invite', ...(parent ? { parent } : {}) })
  }
  return (
    <>
      <header className="board-column flex shrink-0 items-center justify-between py-1">
        <Button
          variant="ghost"
          className="h-11 rounded-lg"
          aria-label="Back to Board"
          onClick={back}
        >
          <ArrowLeft />
          Board
        </Button>
        {post?.body && (
          <Button
            className="board-delegate ml-auto mr-2 h-11 rounded-lg"
            disabled={post.running}
            onClick={() => act({ kind: 'delegate' })}
          >
            <UsersRound />
            Delegate
          </Button>
        )}
        <Button
          size="icon"
          variant="ghost"
          aria-label="Delete post"
          className="text-muted-foreground"
          disabled={!post || post.running}
          onClick={() => act({ kind: 'delete' })}
        >
          <Trash2 className="size-[18px]" />
        </Button>
      </header>
      {post && display ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" ref={pane}>
          <div className="board-column board-discussion pb-3">
            <article className="space-y-1.5 py-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Byline at={post.createdAt} fromSlack={post.fromSlack} />
                <OperationsLink domain="work" target={{ kind: 'discussion', id: post.id }}>
                  Inspect work
                </OperationsLink>
                {post.project && (
                  <span className="rounded-lg bg-[var(--brand-surface)] px-2 py-1 text-xs font-medium text-[var(--brand)]">
                    {projectNames[post.project]}
                  </span>
                )}
              </div>
              <h2 className="text-2xl leading-tight font-semibold tracking-tight">
                {display.title}
              </h2>
              {original ? (
                <div className="text-[15px] leading-relaxed">
                  <MentionBody request={original} />
                </div>
              ) : (
                display.body &&
                !(post.fromSlack && display.body === display.title) && (
                  <p className="text-[15px] leading-relaxed whitespace-pre-wrap">{display.body}</p>
                )
              )}
              <Attachments items={post.attachments} />
              <div className="board-actions">
                <Votes post={post} dispatch={dispatch} />
                <Button variant="ghost" onClick={() => act({ kind: 'reply' })}>
                  <MessageCircle />
                  Comment
                </Button>
                <Button
                  variant="secondary"
                  className="ml-auto"
                  disabled={post.running}
                  aria-label="Discuss post with agents"
                  onClick={() => act({ kind: 'invite' })}
                >
                  <MessagesSquare />
                  Discuss
                </Button>
              </div>
            </article>
            {post.run && (
              <div className="board-progress">
                <Progress
                  run={post.run}
                  bots={state.bots}
                  id={post.id}
                  dispatch={dispatch}
                  again={continueRun}
                />
                <SaveWorkflow state={state} dispatch={dispatch} post={post} />
              </div>
            )}
            <h2 className="mt-2 border-t pt-1.5 text-base font-semibold">
              Comments{' '}
              <span className="ml-1 text-sm font-medium text-muted-foreground">
                {post.commentCount}
              </span>
            </h2>
            {!post.commentCount && !post.running && (
              <p className="text-sm text-muted-foreground">
                Write the first comment or invite agents to discuss your post.
              </p>
            )}
            <Comments bots={state.bots} post={post} dispatch={dispatch} act={act} />
          </div>
          {action?.kind === 'invite' && (
            <Invite
              state={state}
              post={post}
              dispatch={dispatch}
              parentId={action.parent?.id}
              close={close}
            />
          )}
          {action?.kind === 'delegate' && (
            <Delegation
              state={state}
              post={post}
              ownerComment={action.parent}
              dispatch={dispatch}
              close={close}
            />
          )}
          {action?.kind === 'feedback' && (
            <Delegation
              state={state}
              draft={action.draft}
              dispatch={dispatch}
              close={close}
              onStarted={select}
            />
          )}
          {action?.kind === 'reply' && (
            <Write post={post} dispatch={dispatch} parent={action.parent} close={close} />
          )}
          {action?.kind === 'delete' && (
            <Panel title="Delete this post?" close={close}>
              <p className="mb-5 text-sm text-muted-foreground">
                “{display.title}” and all its comments will be permanently deleted.
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" disabled={deleting} onClick={close}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  disabled={deleting || post.running}
                  onClick={() => void remove()}
                >
                  Delete post
                </Button>
              </div>
            </Panel>
          )}
        </div>
      ) : (
        <div className="m-auto p-6 text-center text-sm text-muted-foreground" role="status">
          {query.isError ? (
            <>
              <p className="mb-3">{query.error.message}</p>
              <Button variant="outline" onClick={() => void query.refetch()}>
                Try again
              </Button>
            </>
          ) : (
            <LoaderCircle className="size-6 animate-spin" aria-label="Loading discussion" />
          )}
        </div>
      )}
    </>
  )
}

export function Board({
  state,
  dispatch,
  jump,
  project,
  changeProject,
}: Props & { project: ProjectKey | undefined; changeProject: (key?: ProjectKey) => void }) {
  const [active, select] = useState(() => sessionStorage.getItem('discussion') ?? '')
  const [writing, write] = useState<'post' | 'delegate'>()
  const [order, sort] = useState(orders[0]!)
  const current = state.discussions.find((post) => post.id === active)
  const posts = current
    ? []
    : state.discussions
        .filter((item) => !project || project === discussionProject(item))
        .map((item) => displayBrief(item, state.slackRequests))
  useEffect(() => {
    if (current) sessionStorage.setItem('discussion', current.id)
    else sessionStorage.removeItem('discussion')
  }, [current?.id])
  return (
    <section
      className="board flex min-h-0 min-w-0 flex-1 flex-col"
      aria-label="Private discussion board"
    >
      {current ? (
        <Detail
          key={current.id}
          select={select}
          jump={jump}
          id={current.id}
          state={state}
          dispatch={dispatch}
          back={() => select('')}
        />
      ) : (
        <>
          <header className="board-column board-scope">
            {posts.length > 0 && (
              <div className="board-sort flex shrink-0 gap-1" role="group" aria-label="Sort posts">
                {orders.map((item) => (
                  <button
                    key={item.label}
                    className="flex h-11 min-w-0 items-center justify-center gap-1.5 border-b-2 border-transparent px-3 text-sm font-medium text-muted-foreground hover:text-foreground aria-pressed:border-foreground aria-pressed:text-foreground"
                    aria-pressed={item === order}
                    onClick={() => sort(item)}
                  >
                    <item.icon className="size-4" />
                    {item.label}
                  </button>
                ))}
              </div>
            )}
            {state.projects && (
              <ProjectFilter
                value={project}
                change={changeProject}
                label="Filter Board by project"
              />
            )}
            <div className="board-header flex items-center gap-2">
              <Button variant="outline" onClick={() => write('post')}>
                <Plus />
                New post
              </Button>
              <Button onClick={() => write('delegate')}>
                <UsersRound />
                Delegate
              </Button>
            </div>
            {project && <span>New posts will open in {projectNames[project]}.</span>}
          </header>
          {!posts.length ? (
            <div className="board-column flex min-h-0 flex-col items-center overflow-y-auto px-3 py-8 text-center">
              <div className="mb-2 flex items-center -space-x-2" aria-hidden="true">
                <Person id="planner" name="Planner" size="size-10" />
                <Person id="reviewer" name="Reviewer" size="size-14" />
                <Person name="Builder" size="size-10" />
              </div>
              <h2 className="text-xl font-semibold tracking-tight">Start a discussion</h2>
              <p className="mt-2 max-w-72 text-sm leading-relaxed text-muted-foreground">
                Invite agents to discuss a question, or delegate work to a team and get a summary
                from Piteser.
              </p>
              <Button
                variant="outline"
                className="mt-5 h-11 rounded-full"
                onClick={() => write('post')}
              >
                Create your first post
              </Button>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              <div className="board-column divide-y pb-6">
                {posts.toSorted(order.compare).map((post) => {
                  const excerpt = post.fromSlack && post.preview.startsWith(post.title)
                  return (
                    <article key={post.id} className="board-row" aria-label={post.title}>
                      <div className="min-w-0">
                        <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                          <Byline at={post.createdAt} fromSlack={post.fromSlack} />
                          {discussionProject(post) && (
                            <span className="rounded-md bg-[var(--brand-surface)] px-2 py-0.5 text-xs font-medium text-[var(--brand)]">
                              {projectNames[discussionProject(post)!]}
                            </span>
                          )}
                          {post.running && (
                            <span className="flex items-center gap-1.5 text-xs font-medium text-indigo-700 dark:text-indigo-300">
                              <LoaderCircle className="size-3.5 animate-spin" />
                              In progress
                            </span>
                          )}
                        </div>
                        <h2>
                          <button
                            aria-label={post.title}
                            className="group flex min-h-11 w-full flex-col justify-center gap-0.5 text-left"
                            onClick={() => select(post.id)}
                          >
                            <span className="line-clamp-2 text-base leading-snug font-semibold tracking-tight group-hover:underline">
                              {post.title}
                              {excerpt && post.preview.length > post.title.length && '…'}
                            </span>
                            {!excerpt && (
                              <span className="line-clamp-2 text-sm text-muted-foreground">
                                {post.preview}
                              </span>
                            )}
                          </button>
                        </h2>
                      </div>
                      <div className="board-actions">
                        <Votes post={post} dispatch={dispatch} />
                        <Button variant="secondary" onClick={() => select(post.id)}>
                          <MessageCircle />
                          {post.commentCount} {post.commentCount === 1 ? 'comment' : 'comments'}
                        </Button>
                      </div>
                    </article>
                  )
                })}
              </div>
            </div>
          )}
          {writing === 'post' && (
            <Write
              project={project}
              dispatch={dispatch}
              close={() => write(undefined)}
              created={select}
            />
          )}
          {writing === 'delegate' && (
            <Delegation
              state={state}
              dispatch={dispatch}
              close={() => write(undefined)}
              draft={{ title: '', body: '', project }}
              onStarted={select}
            />
          )}
        </>
      )}
    </section>
  )
}
