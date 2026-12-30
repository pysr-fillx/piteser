import { deadlineSignal } from '@piteser/core/deadlines'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  boardTakeaway,
  botLabel,
  projectRecipients,
  projectMembers,
  teamProject,
  runLimit,
  latestAssignment,
  slackDisplayText,
  slackUserTag,
  suggestSpecialists,
  slackReportPeriod,
  slackVerification,
  specialistProject,
  workflowDiscussionId,
  type BoardComment,
  type Bot,
  type ChatContext,
  type Discussion,
  type DiscussionCommand,
  type DiscussionRun,
  type ProjectKey,
  type Question,
  type Schedule,
  type SlackVerification,
  type SlackVerificationTarget,
  type Workflow,
  type WorkflowCommand,
  type SlackRequest,
} from '@piteser/core'
import { slackSubjectProject } from '@piteser/core/operations/routing'
import type { Connectors } from './connectors.ts'
import type { Models } from './index.ts'
import type { SpecialistContext } from './specialist-context.ts'
import { preparePatch, type Report } from './prepare-patch.ts'
import { checkPatchFeedback, editPatchNote } from './patch-notes.ts'
import { checkSupport } from './files.ts'
import { asksForSilence, draftReview, readDraft, researchReply } from './slack-draft.ts'
import { answerEvidence, publicAnswer, type AnswerEvidence } from './agent-answer.ts'
import { privateBrief, privateFollowup } from './slack-decision.ts'
import { AgentError, type DomainEvent, type Store } from './store.ts'

type Active = {
  id: string
  controller: AbortController
  automatic: boolean
  maintainerAccess: ChatContext['maintainerAccess']
  request: (SlackRequest & { ownerId: string }) | undefined
  evidence?: AnswerEvidence
  workflow?: { questionId: string; target?: SlackVerificationTarget; scheduled?: true }
  verification?: SlackVerification | undefined
}
type Plan = Pick<DiscussionRun, 'participants' | 'rounds' | 'parentId' | 'delegation'>
type Start = Extract<DiscussionCommand, { type: 'discussion.delegate' | 'discussion.start' }>

function newPost(
  id: string,
  { title, body, project }: Pick<Discussion, 'title' | 'body' | 'project'>,
  now: number,
  attachments?: Discussion['attachments'],
): Discussion {
  return {
    id,
    title,
    body,
    ...(project ? { project } : {}),
    ...(attachments ? { attachments } : {}),
    preview: (body || attachments?.[0]?.name || '')
      .replace(/\s+/g, ' ')
      .slice(0, 180)
      .toWellFormed(),
    createdAt: now,
    updatedAt: now,
    vote: 0,
    commentCount: 0,
    comments: [],
    running: false,
  }
}

// A reply invitation shares only the chosen comment's files. The rest of
// the thread remains text-only. A delegation shares the written brief only.
function selectedFiles(post: Discussion, { parentId, delegation }: Plan) {
  if (delegation) return
  return parentId
    ? post.comments.find((item) => item.id === parentId)?.attachments
    : post.attachments
}

// Check the whole planned branch before making the first model call.
function checkBranch(post: Discussion, id: string | undefined, additional: number) {
  if (!id) return
  const byId = new Map(post.comments.map((comment) => [comment.id, comment]))
  let depth = additional
  let cursor: string | undefined = id
  while (cursor) {
    const comment = byId.get(cursor)
    if (!comment) throw new AgentError('Comment not found.', 404)
    if (++depth > 64)
      throw new AgentError('This branch is too deep. Reply to the post or an earlier comment.', 422)
    cursor = comment.parentId
  }
}

function append(post: Discussion, comment: BoardComment): Discussion {
  return {
    ...post,
    updatedAt: comment.createdAt,
    comments: [...post.comments, comment],
    commentCount: post.comments.length + 1,
  }
}

// Keep each project's reports inside its own delegation, including when
// someone invites a freeform participant to the same post later on.
function context(post: Discussion, run: DiscussionRun, index: number, automatic: boolean) {
  const { name, role, provider, model } = run.participants[index % run.participants.length]!
  const { delegation } = run
  const specialist = delegation?.specialists[index]
  const ownerComment =
    delegation && run.parentId
      ? post.comments.find((item) => item.id === run.parentId && !item.author)
      : undefined
  const project = specialist && specialistProject(specialist.id)
  // Delegated replies are append-only and always committed in team order.
  // The coordinator alone can read reports across project boundaries.
  const replies = post.comments.filter((item) => item.runId === run.id)
  const visible =
    delegation && specialist
      ? replies.filter((_, i) => specialistProject(delegation.specialists[i]!.id) === project)
      : replies
  const parentId = visible.at(-1)?.id ?? run.parentId
  const related = (item: BoardComment) => item.runId === run.id || item.id === run.parentId
  const shared = delegation
    ? visible
    : post.comments.filter(
        (item, i) => !item.boardRole && (related(item) || i >= post.comments.length - 16),
      )
  const input: ChatContext = {
    threadId: 'discussion:' + run.id,
    runId: run.id + ':' + index,
    discussion: { name, role },
    selection: { provider, model },
    history: [],
    tasks: [],
    memories: [],
    prompt: JSON.stringify({
      post: {
        id: post.id,
        author: post.fromSlack ? 'Slack mention' : 'Owner',
        title: post.title,
        body: post.body,
      },
      ...(ownerComment ? { ownerComment: ownerComment.body } : {}),
      comments: shared.map((item, i) => ({
        id: item.id,
        parentId: item.parentId,
        author: item.author?.name ?? 'Owner',
        // The private coordinator can check both bases and the payment
        // status even when a specialist omits them from their prose.
        ...(!specialist && delegation && item.projectChecks?.some((c) => c.cup || c.github?.example)
          ? {
              hostChecks: item.projectChecks.map(({ cup, github }) => ({
                cup,
                policyExample: github?.example,
              })),
            }
          : {}),
        // Only the selected engineer receives the approved files. Their
        // comments can quote source, so pass only host-computed test facts.
        body:
          delegation?.workspace && i === 0
            ? (item.handoff ?? 'Private source review. No draft available.')
            : related(item)
              ? item.body
              : item.body.slice(0, 1200),
      })),
      replyTo: parentId ?? 'post',
    }),
  }
  if (delegation) {
    input.bot = specialist ?? delegation.coordinator
    input.boardRole = specialist ? 'specialist' : 'coordinator'
    if (specialist) {
      input.projectQuery = [post.title, post.body, ownerComment?.body].filter(Boolean).join('\n')
      input.allowAws =
        !automatic &&
        !post.fromSlack &&
        !ownerComment &&
        !!project &&
        delegation.specialists.every((bot) => specialistProject(bot.id) === project)
    }
  }
  return { input, parentId, shared }
}

type AssignSlack = (post: string, project: ProjectKey) => DomainEvent[]

export class DiscussionBoard {
  private readonly assignSlack: AssignSlack
  private readonly canRead: (id: string) => boolean
  private readonly projects: SpecialistContext | undefined
  private readonly slack: Connectors['slackVerification']
  private readonly store: Store
  private readonly models: Models
  private readonly shutdown: AbortSignal
  private readonly active = new Map<string, Active>()
  private readonly pending = new Set<Promise<void>>()
  private readonly detach: () => void

  constructor(
    store: Store,
    models: Models,
    shutdown: AbortSignal,
    services: Connectors,
    assignSlack: AssignSlack,
    canRead: (id: string) => boolean,
  ) {
    this.canRead = canRead
    this.assignSlack = assignSlack
    this.store = store
    this.projects = services.specialists
    this.slack = services.slackVerification
    this.models = models
    this.shutdown = shutdown
    for (const summary of store.discussions()) {
      if (!summary.running) continue
      const post = store.read('discussion', summary.id)!
      if (!post.run) continue
      this.end(
        post,
        post.run,
        post.run.status === 'stopping'
          ? undefined
          : 'Interrupted by restart. Start a new discussion round.',
      )
    }
    this.detach = store.subscribe(({ type, id, runId, nextTurn }) => {
      if (type !== 'discussion.started' && type !== 'discussion.reply_posted') return
      if (!runId || nextTurn === undefined || shutdown.aborted) return
      // Let every subscriber observe the committed reply before we claim the
      // next turn. A provider completion never calls another provider directly.
      const job = Promise.resolve().then(() => this.claim(id, runId, nextTurn))
      this.pending.add(job)
      void job.then(
        () => this.pending.delete(job),
        () => {
          this.pending.delete(job)
          console.error('Could not persist a discussion turn.')
        },
      )
    })
  }

  get running() {
    return this.active.size
  }

  private recipient(expected: Bot, coordinator: boolean, project?: Discussion['project']) {
    const bot = this.store.read('bot', expected.id)
    if (!bot || bot.coordinator !== coordinator || !isDeepStrictEqual(bot, expected))
      throw new AgentError('The team changed. Review the delegation again.', 409)
    if (project && !projectMembers(project, [bot], this.store.list('project')).length)
      throw new AgentError('Review this project’s team before delegating.', 409)
    return bot
  }

  private plan(post: Discussion, cmd: Start): Plan {
    if (cmd.type === 'discussion.start') {
      if (cmd.parentId && post.comments.find((item) => item.id === cmd.parentId)?.boardRole)
        throw new AgentError('Start a new delegation to involve other agents.', 409)
      return { participants: cmd.participants, parentId: cmd.parentId, rounds: cmd.rounds ?? 1 }
    }
    if (!post.body) throw new AgentError('Add a written brief before delegating.', 422)
    const specialists = cmd.specialists.map((bot) => this.recipient(bot, false, post.project))
    const coordinator = this.recipient(cmd.coordinator, true)
    const { workspace, ownerCommentId } = cmd
    if (ownerCommentId) {
      const comment = post.comments.find((item) => item.id === ownerCommentId)
      if (workspace || cmd.create || !comment?.body || comment.author || comment.attachments)
        throw new AgentError('Select your own text-only comment for research.', 422)
    }
    if (workspace) {
      const engineer = specialists[0]!.id
      const project = specialistProject(engineer)
      if (
        !cmd.create &&
        (cmd.reviewedBrief?.title !== post.title || cmd.reviewedBrief.body !== post.body)
      )
        throw new AgentError('The brief changed. Review it again before sharing files.', 409)
      if (
        !this.projects?.patch ||
        !project ||
        !engineer.endsWith('-engineer') ||
        specialists.some((bot) => specialistProject(bot.id) !== project) ||
        !this.projects.scopes[engineer]?.workspaces?.some((item) =>
          isDeepStrictEqual(item, workspace),
        )
      )
        throw new AgentError('Review the engineer, repository and files again.', 409)
    }
    const participants = [...specialists, coordinator].map((bot) => ({
      name: botLabel(bot),
      role: bot.role,
      provider: bot.provider,
      model: bot.model,
    }))
    const names = participants.map(({ name }) => name.normalize('NFKC').toLowerCase())
    if (new Set(names).size !== names.length)
      throw new AgentError('Choose a distinct name for each agent.', 409)
    return {
      participants,
      ...(ownerCommentId ? { parentId: ownerCommentId } : {}),
      rounds: 1,
      delegation: { specialists, coordinator, ...(workspace ? { workspace } : {}) },
    }
  }

  dispatch(key: string, cmd: DiscussionCommand, runningChats: number, session?: string) {
    if (!this.canRead(cmd.id)) throw new AgentError('Discussion not found.', 404)
    if (cmd.type === 'discussion.delegate' && !session)
      throw new AgentError('Use your paired app to delegate work.', 403)
    if (cmd.type === 'discussion.delegate') checkPatchFeedback(this.store, cmd)
    const existing = this.store.read('discussion', cmd.id)
    const now = Date.now()
    if (cmd.type === 'discussion.create') {
      if (cmd.project && !session) throw new AgentError('Open this project in the paired app.', 403)
      if (existing) throw new AgentError('That discussion already exists.', 409)
      const files = this.store.files.prepare(cmd.attachmentIds, session)
      this.store.commit(
        key,
        {
          type: 'discussion.created',
          files,
          discussion: newPost(cmd.id, cmd, now, files?.attachments),
        },
        ...(session && cmd.project ? this.assignSlack(cmd.id, cmd.project) : []),
      )
      return 'Discussion posted.'
    }
    const create = cmd.type === 'discussion.delegate' ? cmd.create : undefined
    if (create && existing) throw new AgentError('That discussion already exists.', 409)
    const post = create ? newPost(cmd.id, create, now) : existing
    if (!post) throw new AgentError('Discussion not found.', 404)
    if (post.project && !session) throw new AgentError('Open this project in the paired app.', 403)

    switch (cmd.type) {
      case 'discussion.patch_note':
      case 'discussion.patch_note_remove':
        if (!session) throw new AgentError('Review this patch in the paired app.', 403)
        return editPatchNote(this.store, key, post, cmd)
      case 'discussion.comment': {
        checkBranch(post, cmd.parentId, 1)
        const files = this.store.files.prepare(cmd.attachmentIds, session)
        const comment: BoardComment = {
          id: randomUUID(),
          body: cmd.body,
          ...(files ? { attachments: files.attachments } : {}),
          parentId: cmd.parentId,
          vote: 0,
          createdAt: now,
        }
        this.store.commit(key, {
          type: 'discussion.commented',
          discussion: append(post, comment),
          files,
        })
        return 'Comment posted.'
      }
      case 'discussion.vote': {
        checkBranch(post, cmd.commentId, 0)
        const discussion = cmd.commentId
          ? {
              ...post,
              comments: post.comments.map((c) =>
                c.id === cmd.commentId ? { ...c, vote: cmd.value } : c,
              ),
            }
          : { ...post, vote: cmd.value }
        this.store.commit(key, { type: 'discussion.voted', discussion })
        return 'Vote updated.'
      }
      case 'discussion.delete':
        if (post.running) throw new AgentError('Stop the discussion before deleting it.', 409)
        this.store.commit(key, { type: 'discussion.deleted', id: post.id })
        return 'Discussion deleted.'
      case 'discussion.delegate':
      case 'discussion.start': {
        return this.start(key, post, cmd, runningChats, session)
      }
      case 'discussion.stop': {
        const active = this.active.get(post.id)
        const run = post.run
        if (!active || run?.status !== 'running' || run.id !== active.id)
          throw new AgentError('This discussion has already stopped.', 409)
        this.store.commit(key, {
          type: 'discussion.stop_requested',
          discussion: { ...post, run: { ...run, status: 'stopping' } },
        })
        active.controller.abort()
        return 'Discussion stopping.'
      }
    }
  }

  // Only the workflow service can supply a resolved host target. Never
  // interpret fields in a reusable brief as approval for a live lookup.
  fromWorkflow(
    key: string,
    cmd: Extract<WorkflowCommand, { type: 'workflow.start' }>,
    job: Workflow,
    target: SlackVerificationTarget | undefined,
    running: number,
    origin: ({ session: string } | { schedule: Schedule }) &
      Pick<Question, 'scheduleId' | 'scheduleOrigin'>,
  ) {
    const id = workflowDiscussionId(cmd.id)
    if (this.store.read('discussion', id))
      throw new AgentError('This brief is already on the Board.', 409)
    const create = { ...cmd.reviewedBrief, ...(job.project ? { project: job.project } : {}) }
    const automatic = 'schedule' in origin
    const { scheduleId } = origin
    let occurrence: Omit<NonNullable<Discussion['scheduleOrigin']>, 'automatic'> | undefined =
      origin.scheduleOrigin
    if (!occurrence && scheduleId) {
      // Legacy drafts have only the rule ID. A later "pending" check is
      // never evidence for their origin. Leave missing evidence unknown.
      const rule = this.store.read('schedule', scheduleId)
      const prepared = rule?.history.find(
        (entry) => entry.questionId === cmd.id && entry.outcome === 'prepared',
      )
      occurrence = { id: scheduleId, sourceRevision: prepared?.sourceRevision }
    }
    const post = {
      ...newPost(id, create, Date.now()),
      workflowId: job.id,
      workflowVersion: job.version,
      ...(occurrence ? { scheduleOrigin: { ...occurrence, automatic } } : {}),
    }
    return this.start(
      key,
      post,
      {
        type: 'discussion.delegate',
        id,
        create,
        specialists: cmd.specialists,
        coordinator: cmd.coordinator,
      },
      running,
      'session' in origin ? origin.session : undefined,
      undefined,
      {
        questionId: cmd.id,
        ...(target ? { target } : {}),
        ...('schedule' in origin ? { scheduled: true as const } : {}),
      },
      'schedule' in origin ? origin.schedule : undefined,
    )
  }

  // Only the inbox worker can present a durable queue entry. Derive the
  // entire team locally and never accept a workspace, files or a session.
  fromSlack(request: SlackRequest, runningChats: number) {
    const id = 'brief-' + request.id
    if (!this.store.read('slackWork', request.id) || this.store.read('discussion', id))
      throw new AgentError('Mention already handled.', 409)
    if (Array.from(this.active.values()).some((item) => item.automatic))
      throw new AgentError('Another Slack delegation is running.', 429)
    const providers = this.models.providers()
    const bots = this.store
      .list('bot')
      .filter((bot) =>
        providers.some((p) => p.id === bot.provider && p.available && p.models.includes(bot.model)),
      )
    const coordinator = bots.find((bot) => bot.id === 'piteser' && bot.coordinator)
    const team = bots.filter(
      (bot) => specialistProject(bot.id) || bot.id === 'planner' || bot.id === 'reviewer',
    )
    // Select from the request itself before falling back to the source channel.
    // A display name that happens to contain a project name has no routing power.
    const followup = privateFollowup(request)
    const screened = followup || request.agentQuestion
    const brief = screened ? privateBrief(request) : undefined
    if ((screened && !brief) || (!request.routing && request.followupContext))
      throw new AgentError('Review this brief manually.', 422)
    const subject = brief?.current ?? request.text.replace(slackUserTag, ' ').trim()
    // A missing saved route is a legacy handoff. Never reconstruct a prior
    // goal from messages discovered after its queue receipt.
    const route =
      request.routing?.project ??
      (projectRecipients(subject).length || slackSubjectProject(subject)
        ? subject
        : (request.channelLabel ?? ''))
    const specialists = suggestSpecialists(team, route)
    if (!coordinator || !specialists.length)
      throw new AgentError('No team is available for private research.', 422)
    const title = subject
      .split('\n')[0]!
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\*([^*]+)\*$/, '$1')
      .slice(0, 80)
      .toWellFormed()
    const body = brief
      ? brief.current +
        (brief.earlier ? '\n\nEarlier request in this thread\n' + brief.earlier : '')
      : slackDisplayText(request.text, request.userLabels).trim()
    if (!title || !body || body.length > 12000)
      throw new AgentError('Review this brief manually.', 422)
    const create = { title, body }
    const post = { ...newPost(id, create, Date.now()), fromSlack: true as const }
    return this.start(
      'slack-board:' + request.id,
      post,
      {
        type: 'discussion.delegate',
        id,
        specialists,
        coordinator,
        create,
      },
      runningChats,
      undefined,
      { id: request.id, inherited: !!brief?.earlier },
    )
  }

  private start(
    key: string,
    post: Discussion,
    cmd: Start,
    runningChats: number,
    session?: string,
    mention?: { id: string; inherited: boolean },
    workflow?: Active['workflow'],
    schedule?: Schedule,
  ) {
    if (post.running || this.active.has(post.id))
      throw new AgentError('This discussion is already running.', 409)
    const plan = this.plan(post, cmd)
    const total = Math.min(6, plan.rounds * plan.participants.length)
    checkBranch(post, plan.parentId, total)
    if (this.running + runningChats >= runLimit)
      throw new AgentError('Too many simultaneous runs.', 429)
    const providers = this.models.providers()
    const files = selectedFiles(post, plan)
    if (files && !session) throw new AgentError('Use your paired app to share files.', 403)
    for (const person of plan.participants) {
      const selected = providers.find((p) => p.id === person.provider)
      if (!selected?.available || !selected.models.includes(person.model))
        throw new AgentError('Choose an available model for each participant.', 422)
      checkSupport(selected, person.model, files)
    }
    const run: DiscussionRun = {
      id: randomUUID(),
      status: 'running',
      ...plan,
      completed: 0,
      nextTurn: 0,
      total,
    }
    const facts: DomainEvent[] = []
    if (schedule) facts.push({ type: 'schedule.checked', schedule })
    else if (workflow) facts.push({ type: 'question.started', id: workflow.questionId })
    if (mention) facts.push({ type: 'slack.delegated', id: mention.id })
    if (cmd.type === 'discussion.delegate' && cmd.create)
      facts.push({ type: 'discussion.created', discussion: post })
    facts.push({
      type: 'discussion.started',
      discussion: {
        ...post,
        assignment: latestAssignment(post),
        run,
        running: true,
        updatedAt: Date.now(),
      },
    })
    // Freeze the audience before any model call. Public bot answers get only
    // the separate primary-snapshot evidence, never a live connector.
    const request =
      post.fromSlack && plan.delegation && !plan.delegation.workspace
        ? this.store.read('slackRequest', post.id.slice('brief-'.length))
        : undefined
    const team = plan.delegation?.specialists
    if (session && !post.fromSlack && !workflow && team && !post.run) {
      const project = post.project ?? teamProject(team.map((person) => person.id))
      if (project) facts.push(...this.assignSlack(post.id, project))
    }
    const scope = this.projects?.scopes['cashmine-maintainer']
    let maintainerAccess: ChatContext['maintainerAccess']
    if (
      !workflow &&
      !plan.delegation?.workspace &&
      team?.some((bot) => bot.id === 'cashmine-maintainer') &&
      team.every((bot) => specialistProject(bot.id) === 'cashmine')
    ) {
      if (!post.fromSlack && session) maintainerAccess = 'paired'
      else if (
        post.fromSlack &&
        request?.status === 'pending' &&
        request.intent === 'investigate' &&
        scope?.privateResearch &&
        (scope.aws || scope.github) &&
        // A team inferred from an earlier message cannot enable a live check.
        (mention ? !mention.inherited && !request.agentQuestion : !request.deciding)
      )
        maintainerAccess = 'privateSlack'
    }
    this.active.set(post.id, {
      id: run.id,
      controller: new AbortController(),
      automatic: !!mention,
      request,
      maintainerAccess,
      ...(workflow ? { workflow } : {}),
    })
    try {
      this.store.commit(key, ...facts)
    } catch (error) {
      this.active.delete(post.id)
      throw error
    }
    return 'Discussion started.'
  }

  private async report(input: ChatContext, signal: AbortSignal): Promise<Report> {
    let body = ''
    for await (const delta of this.models.generate(input, signal)) {
      signal.throwIfAborted()
      body += delta
      if (body.length > 8000) throw new Error('Comment too long')
    }
    if (!body.trim()) throw new Error('Empty comment')
    return { body: body.trim(), takeaway: boardTakeaway(body) }
  }

  // A separate, stateless check sees the question, public answer and selected
  // source facts only. A timeout, refusal or malformed verdict requires review.
  private async checkAnswer(
    input: ChatContext,
    question: string,
    reply: string,
    evidence: AnswerEvidence,
    signal: AbortSignal,
  ) {
    try {
      const result = await this.report(
        {
          slackAnswerCheck: true,
          selection: input.selection,
          runId: randomUUID(),
          threadId: randomUUID(),
          history: [],
          tasks: [],
          memories: [],
          prompt: JSON.stringify({ question, reply, evidence }),
        },
        AbortSignal.any([signal, deadlineSignal(30000)]),
      )
      return result.body === 'SEND'
    } catch {
      signal.throwIfAborted()
      return false
    }
  }

  // Only paired delegations can reach this point. Match the original brief
  // against the host policy before seeing a single word of model output.
  private async verifySlack(
    post: Discussion,
    run: DiscussionRun,
    signal: AbortSignal,
    workflow?: Active['workflow'],
  ) {
    const specialists = run.delegation?.specialists
    if (!this.slack || !specialists?.length) return
    const project = specialistProject(specialists[0]!.id)
    if (!project || !specialists.every((bot) => specialistProject(bot.id) === project)) return
    const target = workflow
      ? workflow.target
      : this.slack.select(project, post.title + '\n' + post.body, post.createdAt)
    if (!target) return
    try {
      const result = slackVerification.safeParse(await this.slack.verify(target, signal))
      if (
        result.success &&
        Object.entries(target).every(
          ([key, value]) => result.data[key as keyof typeof target] === value,
        )
      )
        return result.data
    } catch {
      signal.throwIfAborted()
    }
    return { ...target, status: 'unavailable' as const }
  }

  private async claim(id: string, runId: string, index: number) {
    const active = this.active.get(id)
    if (active?.id !== runId) return
    const post = this.store.read('discussion', id)
    const run = post?.run
    if (
      !post ||
      !run ||
      run.id !== runId ||
      run.nextTurn !== index ||
      run.completed !== index ||
      index >= run.total
    )
      return
    const receipt = 'discussion:' + runId + ':' + index
    if (this.store.has(receipt)) return
    if (run.status === 'stopping' || this.shutdown.aborted) return this.end(post, run)
    if (run.status !== 'running') return
    const workspace = index === 0 ? run.delegation?.workspace : undefined
    const signal = AbortSignal.any([
      active.controller.signal,
      this.shutdown,
      deadlineSignal(workspace ? 360000 : 120000),
    ])
    // A listener can change the bound account when the start, claim or a
    // prior specialist reply commits. Stop before handing off more input.
    const ensureVisible = () => {
      if (!this.canRead(id)) active.controller.abort()
      signal.throwIfAborted()
    }
    try {
      ensureVisible()
      // Advancing the durable cursor and recording the turn receipt are atomic.
      this.store.commit(receipt, {
        type: 'discussion.turn_claimed',
        discussion: { ...post, run: { ...run, nextTurn: index + 1 } },
      })
      ensureVisible()
      const { input, parentId, shared } = context(post, run, index, active.automatic)
      const { request } = active
      if (active.workflow && input.projectQuery) input.allowAws = false
      if (input.bot?.id === 'cashmine-maintainer' && active.maintainerAccess) {
        // Never start a live check for a dismissed or superseded request.
        const latest = request && this.store.read('slackRequest', request.id)
        if (active.maintainerAccess === 'paired') input.maintainerAccess = 'paired'
        else if (latest?.status === 'pending' && latest.version === request?.version) {
          // Directory labels belong in the human brief. They cannot select
          // a live lookup, a reference number or an operational check.
          const brief = privateBrief(latest)
          if (brief) {
            const comment =
              run.parentId && post.comments.find((c) => c.id === run.parentId && !c.author)
            input.projectQuery = [brief.current, brief.earlier, comment && comment.body]
              .filter(Boolean)
              .join('\n')
            input.maintainerAccess = 'privateSlack'
            input.allowAws = true
          }
        }
      }
      const drafting =
        request?.status === 'pending' && researchReply(request) && !asksForSilence(request.text)
      if (drafting) {
        input.slackBrief = 'investigate'
        const model = run.delegation!.coordinator.model
        if (
          active.automatic &&
          request.agentQuestion &&
          request.deciding &&
          !active.maintainerAccess
        ) {
          // Reuse one bounded snapshot for the whole run. Do not invoke the
          // private project reader, pass directory labels or mix teams.
          const team = run.delegation!.specialists
          const first = team[0]!
          const project = specialistProject(first.id)
          if (!active.evidence) {
            const single = project && team.every((b) => specialistProject(b.id) === project)
            active.evidence = answerEvidence(
              single ? await this.projects?.forReply?.(first.id, post.body, signal) : undefined,
            )
          }
          delete input.projectQuery
          input.slackResearch = { model, direct: true }
          input.prompt = JSON.stringify({
            question: post.body,
            reports: shared.map((comment) => comment.body),
            evidence: active.evidence,
          })
        } else {
          const owner = this.store.read('slackLabels', request.id)?.userLabels[request.ownerId]
          input.slackResearch = { model, ...(owner ? { owner } : {}) }
        }
      } else if (
        active.automatic &&
        (request?.intent === 'readiness' || request?.intent === 'implement')
      ) {
        input.slackBrief = request.intent
      }
      // A bot may have been removed or changed while an earlier specialist worked.
      if (input.bot) this.recipient(input.bot, input.boardRole === 'coordinator', post.project)
      if (
        !active.automatic &&
        !active.workflow?.scheduled &&
        !post.fromSlack &&
        !run.parentId &&
        index === 0 &&
        run.delegation &&
        this.slack
      ) {
        active.verification = await this.verifySlack(post, run, signal, active.workflow)
        ensureVisible()
        this.recipient(input.bot!, false, post.project)
      }
      const verification = active.verification
      if (verification) {
        const { status, channel, title, date } = verification
        input.slackDelivery = {
          status,
          channel,
          title,
          date,
          ...(status === 'verified'
            ? {
                postedAt: new Date(Number(verification.messageTs) * 1000).toISOString(),
                ...(verification.period ? { reportPeriod: slackReportPeriod(verification) } : {}),
              }
            : {}),
        }
      }
      const files = selectedFiles(post, run)
      if (files) input.attachments = this.store.files.forModel(files, 'discussion', id)
      const projectChecks: NonNullable<BoardComment['projectChecks']> = []
      const projectRead = !!(
        input.projectQuery &&
        this.projects &&
        input.bot &&
        specialistProject(input.bot.id)
      )
      if (projectRead)
        input.recordProjectCheck = (receipt) => {
          projectChecks.push(receipt)
        }
      ensureVisible()
      const output = workspace
        ? await preparePatch(workspace, input, this.models, this.projects!.patch!, signal)
        : await this.report(input, signal)
      ensureVisible()
      const draft =
        drafting && input.boardRole === 'coordinator' ? readDraft(output.body) : undefined
      let checked = false
      let suggestion = draft?.suggestion
      if (active.evidence && suggestion) {
        suggestion = publicAnswer(suggestion, active.evidence)
        if (suggestion)
          checked = await this.checkAnswer(input, post.body, suggestion, active.evidence, signal)
      }
      ensureVisible()
      const report = draft?.report ?? output
      // Owner votes and comments can arrive while the model is generating.
      const latest = this.store.read('discussion', id)
      if (
        !latest ||
        latest.run?.id !== runId ||
        latest.run.status !== 'running' ||
        latest.run.completed !== index ||
        latest.run.nextTurn !== index + 1
      )
        return
      const updated = append(latest, {
        id: randomUUID(),
        parentId,
        ...report,
        ...(input.boardRole === 'specialist'
          ? {
              projectRead: projectChecks.length
                ? ('checked' as const)
                : projectRead && (!workspace || output.patchSource?.baseline)
                  ? ('unreported' as const)
                  : ('skipped' as const),
              ...(projectChecks.length ? { projectChecks } : {}),
            }
          : {}),
        ...(verification && input.boardRole === 'coordinator'
          ? { slackVerification: verification }
          : {}),
        author: run.participants[index % run.participants.length]!,
        boardRole: input.boardRole,
        createdAt: Date.now(),
        vote: 0,
        runId,
      })
      const done = index + 1 === run.total
      // Only an actual host receipt on the saved coordinator report can
      // advance this pointer. A subsequent inconclusive check leaves it alone.
      const summary = updated.comments.at(-1)!
      const delivery = summary.slackVerification
      const verifiedProject = delivery?.status === 'verified' && latestAssignment(latest)?.project
      const discussion: Discussion = {
        ...updated,
        ...(verifiedProject && delivery
          ? {
              lastDelivery: {
                entryId: summary.id,
                project: verifiedProject,
                date: delivery.date,
                checkedAt: summary.createdAt,
              },
            }
          : {}),
        running: !done,
        run: { ...latest.run, completed: index + 1, status: done ? 'completed' : 'running' },
      }
      const reply = { type: 'discussion.reply_posted' as const, discussion }
      if (done) {
        const review =
          draft && request
            ? draftReview(this.store, request.id, request.version, suggestion, checked)
            : []
        this.store.commit(null, reply, { type: 'discussion.completed', discussion }, ...review)
        this.active.delete(id)
      } else this.store.commit(null, reply)
    } catch {
      const latest = this.store.read('discussion', id)
      if (!latest || latest.run?.id !== runId || !latest.running) return
      const stopped = active.controller.signal.aborted || this.shutdown.aborted
      this.end(
        latest,
        latest.run,
        stopped
          ? undefined
          : signal.aborted
            ? 'The participant timed out.'
            : 'The participant could not reply. Check the model and start another round.',
      )
    }
  }

  private end(post: Discussion, run: DiscussionRun, error?: string) {
    const discussion: Discussion = {
      ...post,
      updatedAt: Date.now(),
      running: false,
      run: { ...run, status: error ? 'failed' : 'cancelled', error },
    }
    this.store.commit(null, {
      type: error ? 'discussion.failed' : 'discussion.cancelled',
      discussion,
    })
    this.active.delete(post.id)
  }

  async close() {
    this.detach()
    await Promise.allSettled(this.pending)
    for (const [id, active] of this.active) {
      const post = this.store.read('discussion', id)
      if (post?.run?.id === active.id && post.running) this.end(post, post.run)
    }
  }
}
