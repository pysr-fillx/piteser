import { deadlineSignal } from '@piteser/core/deadlines'
import { randomUUID } from 'node:crypto'
import {
  ask,
  command,
  describeAction,
  botLabel,
  projectMembers,
  projectNames,
  runLimit,
  specialistProject,
  id,
  type Approval,
  type Ask,
  type Bot,
  type FollowUp,
  type ChatContext,
  type Command,
  type MessagingChannels,
  type ProviderInfo,
  type Question,
  type SlackHistory,
  type SlackMentionTransport,
  type Source,
  type Thread,
  type TokenUsage,
  type Turn,
  type Workspace,
} from '@piteser/core'
import { decide, parseProposal, propose } from './actions.ts'
import { DiscussionBoard } from './board.ts'
import { Workflows } from './workflows.ts'
import { Schedules } from './schedules.ts'
import { privateRuns } from './private-schedules.ts'
import { resultKey, searchHistory } from './continuity.ts'
import type { HistoryQuery } from '@piteser/core'
import type { Connectors } from './connectors.ts'
import { checkSupport, type Files } from './files.ts'
import { SlackInbox } from './mentions.ts'
import { recoverDirectReplies } from './delivery.ts'
import { updateInbox } from './inbox.ts'
import { readTimeline, withTimeline } from './timeline.ts'
import { SlackMonitor } from './slack-monitor.ts'
import { PersonalMemory } from './memories.ts'
import { FollowUps } from './follow-ups.ts'
import { AgentError, Store, preview, type DomainEvent } from './store.ts'
import { coordinator, Team } from './team.ts'
import { WorkspaceScope } from './workspace-scope.ts'
import type { DirectSource } from './task-commands.ts'

export { AgentError, Store, type DomainEvent, type Notice } from './store.ts'
export { connectors, type Connectors } from './connectors.ts'
export { projectResearch, type ResearchSource } from './research.ts'
export { taskReport } from './work.ts'
export { accountKey } from './task-commands.ts'
export { recordDirectReply, type DirectReply, type ReplyObserver } from './delivery.ts'
export { specialistContext, type SpecialistContext } from './specialist-context.ts'
export { readSlackTargets } from './slack-targets.ts'

export type Models = {
  providers: () => ProviderInfo[]
  generate: (
    context: ChatContext,
    signal: AbortSignal,
    usage?: (counts: TokenUsage) => void,
  ) => AsyncIterable<string>
}

// Query only on trusted project turns. Keep raw connector inputs out of the
// model adapter, especially when a preceding board reply mentions AWS.
function withProjects(models: Models, projects: Connectors['specialists']): Models {
  if (!projects) return models
  return {
    providers: () => models.providers(),
    async *generate(
      { projectQuery, allowAws, maintainerAccess, recordProjectCheck, ...context },
      signal,
    ) {
      const bot = context.bot
      if (projectQuery && bot && !bot.coordinator && specialistProject(bot.id)) {
        signal.throwIfAborted()
        context.projectContext = await projects.read(
          bot.id,
          projectQuery,
          signal,
          allowAws ?? true,
          recordProjectCheck,
          context.discussion ? maintainerAccess : 'paired',
        )
        signal.throwIfAborted()
      }
      yield* models.generate(context, signal)
    },
  }
}

const runKey = (source: Source, runId: string) => source + ':' + runId

export class Agent {
  readonly store: Store
  readonly files: Files
  readonly models: Models
  readonly services: Connectors
  readonly channels: MessagingChannels
  readonly slackInbox: SlackInbox
  readonly scope: WorkspaceScope
  private monitor?: SlackMonitor
  readonly shutdown = new AbortController()
  private readonly memories: PersonalMemory
  private readonly board: DiscussionBoard
  private readonly workflows: Workflows
  private readonly schedules: Schedules
  private readonly team: Team
  private readonly followUps: FollowUps
  private readonly running = new Map<
    string,
    {
      controller: AbortController
      thread: Thread
      queue?: { bot: Bot; projectVersion?: string | undefined; signal: AbortSignal }
    }
  >()
  private readonly work = new Set<Promise<unknown>>()

  constructor(
    store: Store,
    models: Models,
    services: Connectors,
    channels: MessagingChannels = { slack: false, telegram: false },
  ) {
    store.acquireRuntime()
    recoverDirectReplies(store)
    this.store = store
    this.files = store.files
    this.models = withProjects(withTimeline(models, store.db), services.specialists)
    this.services = services
    this.channels = { slack: channels.slack, telegram: channels.telegram }
    const maintainer = services.specialists?.scopes['cashmine-maintainer']
    this.slackInbox = new SlackInbox(
      store,
      this.shutdown.signal,
      (request) => this.board.fromSlack(request, this.running.size + this.team.assignments.running),
      services.research,
      models,
      !!(maintainer?.privateResearch && (maintainer.github || maintainer.aws)),
      () => this.schedules.scopeChanged(),
    )
    this.scope = new WorkspaceScope(store, this.slackInbox, () => this.schedules.scopeChanged())
    this.memories = new PersonalMemory(
      store,
      () => this.scope.hiddenThreads(),
      () => this.scope.hiddenMemories(),
    )
    this.followUps = new FollowUps(store, this.models, (input, session, revision) => {
      // A retry returns as soon as the private turn owns its text. Later
      // output, cancellation and failures arrive through normal chat state.
      const started = Promise.withResolvers<void>()
      void this.track(
        this.generate(input, 'web', () => {}, undefined, session, true, {
          revision,
          started: started.resolve,
        }),
      ).catch(started.reject)
      return started.promise
    })
    this.board = new DiscussionBoard(
      store,
      this.models,
      this.shutdown.signal,
      services,
      (post, project) => this.slackInbox.assignProject(post, project),
      (id) => this.scope.canRead('discussion', id),
    )
    this.team = new Team(
      store,
      this.models,
      this.shutdown.signal,
      () => this.scope.commands().hidden,
      Boolean(services.specialists),
    )
    this.workflows = new Workflows(store, services, this.board)
    this.schedules = new Schedules(
      store,
      this.workflows,
      privateRuns(
        store,
        services.specialists,
        this.board,
        () => this.running.size + this.team.assignments.running,
      ),
      (kind) => this.scope.hiddenTriggers(kind),
    )
    // A terminated process cannot confirm a partially completed action.
    for (const approval of store.list('approval')) {
      if (approval.status === 'running')
        store.commit(null, {
          type: 'action.failed',
          approval: {
            ...approval,
            status: 'failed',
            error: 'Interrupted by restart. Submit a new request.',
            finishedAt: Date.now(),
          },
        })
    }
    for (const thread of store.list('thread')) {
      if (!thread.running) continue
      const turns = thread.turns.map((t) =>
        t.status === 'running'
          ? { ...t, status: 'failed' as const, reply: 'Interrupted by restart.' }
          : t,
      )
      store.commit(null, {
        type: 'run.failed',
        thread: { ...thread, preview: 'Interrupted by restart.', running: false, turns },
      })
    }
  }

  attachSlackHistory(
    account: Pick<SlackMentionTransport, 'teamId' | 'appId' | 'ownerId'>,
    history: SlackHistory<AbortSignal>,
  ) {
    if (this.monitor || this.shutdown.signal.aborted) throw new Error('Cannot attach Slack history')
    this.monitor = new SlackMonitor(this.store, account, history, this.shutdown.signal, (item) =>
      this.slackInbox.receive(item),
    )
  }

  onScheduleUnavailable(listener: () => void) {
    return this.schedules.onUnavailable(listener)
  }

  snapshot(): Workspace {
    const hidden = this.scope.hiddenThreads()
    const projects = this.store.list('project')
    return {
      revision: this.store.revision,
      projects,
      bots: this.team.list(),
      ...this.workflows.snapshot(),
      schedules: this.schedules.snapshot(),
      ...(this.services.specialists ? { specialistScopes: this.services.specialists.scopes } : {}),
      ...(this.services.slackVerification ? { slackVerificationEnabled: true } : {}),
      ...this.scope.snapshot(hidden),
      automaticMemory: this.memories.automatic,
      memoryHistory: true,
      memoryConflicts: this.memories.conflicts(hidden),
      providers: this.models.providers(),
      connections: this.services.connections,
      ...this.channels,
      ...(this.monitor ? { slackMonitoring: this.monitor.snapshot() } : {}),
    }
  }

  memoryHistory() {
    return this.memories.preview()
  }

  searchHistory(query: HistoryQuery) {
    return searchHistory(this.store.db, query)
  }

  timeline(before?: number) {
    const thread = this.scope.hiddenThreads()
    return readTimeline(
      this.store.db,
      {
        thread,
        task: this.scope.commands(thread).hidden,
        discussion: this.scope.hiddenDiscussions(thread),
      },
      before,
    )
  }

  readThread(id: string) {
    if (!this.scope.canRead('thread', id)) return
    const thread = this.store.read('thread', id)
    if (!thread) return
    // A note initially learned here can have been corrected in a private
    // conversation. Keep the original receipt in SQLite for history review.
    const hidden = this.scope.hiddenMemories()
    if (hidden.size) {
      for (const turn of thread.turns) {
        if (!turn.learnedMemoryIds) continue
        const visible = turn.learnedMemoryIds.filter((memory) => !hidden.has(memory))
        if (visible.length) turn.learnedMemoryIds = visible
        else delete turn.learnedMemoryIds
      }
    }
    return thread
  }

  readDiscussion(id: string) {
    if (this.scope.canRead('discussion', id)) return this.store.read('discussion', id)
  }

  private track<T>(operation: Promise<T>) {
    this.work.add(operation)
    return operation.finally(() => this.work.delete(operation))
  }

  async dispatch(
    requestId: string,
    input: Command,
    caller: Source | DirectSource,
    session?: string,
    active: () => boolean = () => true,
  ) {
    const source = typeof caller === 'string' ? caller : caller.source
    const direct = typeof caller === 'string' ? undefined : caller
    if (direct && this.scope.commandAccounts[direct.source] !== direct.accountKey)
      throw new AgentError('Account changed.', 409)
    const cmd = command.parse(input)
    const key = source + ':' + id.parse(requestId)
    if (this.shutdown.signal.aborted) throw new AgentError('Stopping.', 503)
    if (this.store.has(key)) throw new AgentError('Already processed.', 409)
    switch (cmd.type) {
      case 'delivery.assess': {
        if (caller !== 'web' || !session || !active())
          throw new AgentError('Review direct replies in the paired app.', 403)
        const { id, threadId, source, revision, observation } = cmd
        if (this.scope.hiddenThreads().has(threadId))
          throw new AgentError('This reply is no longer available. Refresh and try again.', 409)
        this.store.commit(key, {
          type: 'delivery.assessed',
          directAssessment: { id, threadId, source, revision, observation, at: Date.now() },
        })
        return 'Your delivery check was recorded. Nothing was sent.'
      }
      case 'followUp.queue':
      case 'followUp.edit':
      case 'followUp.cancel':
      case 'followUp.retry':
        if (source !== 'web' || !session || !active())
          throw new AgentError('Manage follow-ups in the paired app.', 403)
        return this.followUps.dispatch(
          requestId,
          cmd,
          session,
          active,
          cmd.type === 'followUp.queue' ? this.running.get(cmd.after)?.queue : undefined,
        )
      case 'project.update': {
        if (source !== 'web' || !session)
          throw new AgentError('Edit this project in the paired app.', 403)
        const current = this.store.read('project', cmd.id)
        if ((current?.version ?? 'initial') !== cmd.expectedVersion)
          throw new AgentError(
            'This project changed on another device. Reopen its settings to review it.',
            409,
          )
        const generalists = this.team
          .list()
          .filter((b) => !b.coordinator && !specialistProject(b.id))
        if (cmd.generalists.some((id) => !generalists.some((b) => b.id === id)))
          throw new AgentError('Choose current generalists for this project.', 409)
        this.store.commit(key, {
          type: 'project.updated',
          project: {
            id: cmd.id,
            brief: cmd.brief,
            generalists: cmd.generalists,
            version: randomUUID(),
          },
        })
        return projectNames[cmd.id] + ' settings saved.'
      }
      case 'schedule.create':
      case 'schedule.set':
      case 'schedule.edit':
      case 'schedule.delete':
      case 'schedule.prepare':
        if (source !== 'web' || !session)
          throw new AgentError('Manage schedules in the paired app.', 403)
        return this.schedules.dispatch(key, cmd)
      case 'workflow.create':
      case 'workflow.edit':
      case 'workflow.delete':
      case 'workflow.prepare':
      case 'workflow.start':
      case 'question.answer':
      case 'question.withdraw':
        if (source !== 'web' || !session)
          throw new AgentError('Review workflows in the paired app.', 403)
        return this.workflows.dispatch(
          key,
          cmd,
          this.running.size + this.team.assignments.running,
          session,
        )
      case 'inbox.snooze':
      case 'inbox.restore':
      case 'inbox.review':
      case 'inbox.search':
        if (source !== 'web' || !session)
          throw new AgentError('Manage the Inbox in the paired app.', 403)
        return updateInbox(this.store, key, cmd, this.snapshot())
      case 'result.seen': {
        if (source !== 'web' || !session)
          throw new AgentError('Open this result in the paired app.', 403)
        if (!this.scope.canRead(cmd.kind, cmd.id)) throw new AgentError('Result not found.', 404)
        const target = resultKey(cmd)
        // A stale phone can acknowledge only the exact result it displayed.
        if (this.store.read('unread', target)?.revision === cmd.revision)
          this.store.commit(key, { type: 'result.seen', id: target })
        return 'Result seen.'
      }
      case 'slack.monitor':
      case 'slack.recover':
        if (source !== 'web' || !session)
          throw new AgentError('Manage Slack follow-ups in the paired app.', 403)
        if (!this.monitor) throw new AgentError('Slack history is unavailable.', 503)
        return this.track(this.monitor.dispatch(key, cmd))
      case 'slack.reply':
      case 'slack.assess':
      case 'slack.research':
      case 'slack.resolve':
      case 'slack.dismiss':
      case 'slack.allow':
      case 'slack.workspace':
      case 'slack.agentReplies':
      case 'slack.revoke':
        if (source !== 'web' || !session || !active())
          throw new AgentError('Review Slack mentions in the paired app.', 403)
        return this.slackInbox.dispatch(key, cmd)
      case 'discussion.patch_note':
      case 'discussion.patch_note_remove':
        if (source !== 'web' || !session)
          throw new AgentError('Review a patch in the paired app.', 403)
        return this.board.dispatch(
          key,
          cmd,
          this.running.size + this.team.assignments.running,
          session,
        )
      case 'discussion.delegate':
        if (source !== 'web' || !session)
          throw new AgentError('Review the team in the paired app.', 403)
        return this.board.dispatch(
          key,
          cmd,
          this.running.size + this.team.assignments.running,
          session,
        )
      case 'discussion.create':
      case 'discussion.comment':
      case 'discussion.vote':
      case 'discussion.start':
      case 'discussion.stop':
      case 'discussion.delete':
        return this.board.dispatch(
          key,
          cmd,
          this.running.size + this.team.assignments.running,
          source === 'web' ? session : undefined,
        )
      case 'bot.create':
      case 'bot.update':
      case 'bot.delete':
      case 'task.create':
      case 'task.dependencies':
      case 'task.assign':
      case 'task.delegate':
      case 'task.run':
      case 'task.stop':
      case 'task.set':
      case 'task.delete':
        return this.team.dispatch(
          key,
          cmd,
          source,
          this.running.size + this.board.running,
          source === 'web' && Boolean(session),
          direct && { ...direct, requestId },
        )
      case 'memory.resolve':
        if (source !== 'web' || !session)
          throw new AgentError('Review memory in the paired app.', 403)
        return this.memories.dispatch(key, cmd)
      case 'memory.skip':
      case 'memory.import':
        if (source !== 'web') throw new AgentError('Review past chats in the app.', 403)
        return this.memories.dispatch(key, cmd)
      case 'memory.save':
      case 'memory.update':
      case 'memory.forget':
      case 'memory.automatic':
        return this.memories.dispatch(key, cmd, direct)
      case 'lookup.request': {
        const approval = propose({ kind: 'search', service: cmd.service, query: cmd.query }, source)
        this.store.commit(key, { type: 'approval.requested', approval, direct })
        return this.review(approval)
      }
      case 'approval.decide': {
        const approval = this.scope.visibleApprovals().find((item) => item.id === cmd.id)
        if (!approval) throw new AgentError('This request is no longer pending.', 409)
        if ((source !== 'web' || !session) && approval.project)
          throw new AgentError('Review project requests in the paired app.', 403)
        return this.track(
          decide(
            this.store,
            this.services,
            key,
            cmd.id,
            cmd.approve,
            source,
            this.shutdown.signal,
            (record) =>
              this.team.approve(
                key,
                source,
                record,
                cmd.confirmDelegation === true,
                this.running.size + this.board.running,
              ),
            () => active() && this.scope.visibleApprovals().some((item) => item.id === cmd.id),
          ),
        )
      }
      case 'thread.rename':
      case 'thread.pin': {
        if (this.scope.hiddenThreads().has(cmd.id))
          throw new AgentError('Conversation not found.', 404)
        const thread = this.store.read('thread', cmd.id)
        if (!thread) throw new AgentError('Conversation not found.', 404)
        if (thread.project && (source !== 'web' || !session))
          throw new AgentError('Manage project chats in the paired app.', 403)
        if (thread.running) throw new AgentError('Wait for the reply to finish.', 409)
        if (cmd.type === 'thread.rename') {
          this.store.commit(key, {
            type: 'thread.renamed',
            thread: { ...thread, title: cmd.title },
          })
          return 'Conversation renamed.'
        }
        this.store.commit(key, { type: 'thread.pinned', thread: { ...thread, pinned: cmd.pinned } })
        return cmd.pinned ? 'Conversation pinned.' : 'Conversation unpinned.'
      }
      case 'thread.delete': {
        if (this.scope.hiddenThreads().has(cmd.id))
          throw new AgentError('Conversation not found.', 404)
        const thread = this.store.read('thread', cmd.id)
        if (thread?.project && (source !== 'web' || !session))
          throw new AgentError('Manage project chats in the paired app.', 403)
        if (thread?.running) throw new AgentError('Stop this conversation first.', 409)
        const related = this.store.list('approval').filter((a) => a.threadId === cmd.id)
        if (related.some((a) => a.status === 'running'))
          throw new AgentError('Wait for the active request to finish.', 409)
        this.store.commit(
          key,
          { type: 'thread.deleted', id: cmd.id },
          ...this.workflows.forThread(cmd.id),
          ...related.map((a): DomainEvent => ({ type: 'approval.deleted', id: a.id })),
          ...this.store
            .list('memory')
            .filter((m) => m.learned?.threadId === cmd.id)
            .map((m): DomainEvent => ({ type: 'memory.forgotten', id: m.id })),
        )
        return 'Conversation deleted.'
      }
      case 'run.cancel': {
        const active = this.running.get(cmd.id)
        if (
          !active ||
          active.controller.signal.aborted ||
          this.scope.hiddenThreads().has(active.thread.id)
        )
          throw new AgentError('This run has already stopped.', 409)
        if (active.thread.project && (source !== 'web' || !session))
          throw new AgentError('Manage project chats in the paired app.', 403)
        this.store.commit(key, { type: 'run.stop_requested', thread: active.thread })
        active.controller.abort()
        return 'Run stopped.'
      }
    }
  }

  private review(approval: ReturnType<typeof propose>) {
    return `${describeAction(approval.action)}\nReview in Approvals, or reply “approve ${approval.id.slice(0, 8)}” or “deny ${approval.id.slice(0, 8)}”.`
  }

  hasRun(source: Source, runId: string) {
    return this.store.has(runKey(source, runId))
  }

  run(
    input: Ask,
    caller: Source | DirectSource,
    send: (delta: string) => void,
    signal?: AbortSignal,
    session?: string,
    allowLearning = true,
  ) {
    return this.track(this.generate(ask.parse(input), caller, send, signal, session, allowLearning))
  }

  private async generate(
    input: Ask,
    caller: Source | DirectSource,
    send: (delta: string) => void,
    signal: AbortSignal | undefined,
    session: string | undefined,
    allowLearning: boolean,
    followUp?: { revision: string; started: () => void },
  ) {
    const { threadId, runId, prompt, provider, model } = input
    const source = typeof caller === 'string' ? caller : caller.source
    const direct = typeof caller === 'string' ? undefined : caller
    if (
      direct &&
      (direct.threadId !== threadId ||
        this.scope.commandAccounts[direct.source] !== direct.accountKey)
    )
      throw new AgentError('Conversation not found.', 404)
    if (this.scope.hiddenThreads().has(threadId))
      throw new AgentError('Conversation not found.', 404)
    if (signal?.aborted) throw new AgentError('Run stopped.', 409)
    const selected = this.models.providers().find((p) => p.id === provider)
    if (!selected?.available || !selected.models.includes(model))
      throw new AgentError('Choose an available model.', 422)
    const key = runKey(source, runId)
    if (this.store.has(key)) throw new AgentError('Already processed.', 409)
    if (this.running.size + this.board.running + this.team.assignments.running >= runLimit)
      throw new AgentError('Too many simultaneous runs.', 429)
    if (this.shutdown.signal.aborted) throw new AgentError('Stopping.', 503)
    const now = Date.now()
    const previous = this.store.read('thread', threadId)
    if (direct && previous && previous.source !== source)
      throw new AgentError('Conversation not found.', 404)
    const botId = input.botId ?? previous?.botId ?? coordinator
    if (previous && botId !== (previous.botId ?? coordinator))
      throw new AgentError('Start a new room to chat with a different bot.', 409)
    const bot = this.team.get(botId)
    if (previous && input.project !== previous.project)
      throw new AgentError('Start a new chat to change projects.', 409)
    const project = input.project
    const profile = project ? this.store.read('project', project) : undefined
    const roster = project
      ? projectMembers(project, this.team.list(), profile ? [profile] : [])
      : this.team.list()
    if (project) {
      if (source !== 'web' || !session)
        throw new AgentError('Open this project in the paired app.', 403)
      if (input.projectVersion !== (profile?.version ?? 'initial'))
        throw new AgentError(
          'Project settings changed. Review the latest brief before sending.',
          409,
        )
      if (!roster.some((b) => b.id === botId))
        throw new AgentError('This agent is outside the project. Review the team first.', 409)
    }
    if (source !== 'web' && !bot.coordinator)
      throw new AgentError('Only Piteser can receive messages on this channel.', 409)
    if (previous?.running || this.running.has(runId))
      throw new AgentError('A reply is already in progress.', 409)
    const files = this.files.prepare(input.attachmentIds, source === 'web' ? session : undefined)
    checkSupport(selected, model, files?.attachments)
    const label = prompt || files?.attachments[0]?.name || 'New conversation'
    const pending: Turn = {
      id: runId,
      botName: bot.name,
      prompt,
      ...(files ? { attachments: files.attachments } : {}),
      reply: '',
      status: 'running',
      provider,
      model,
      createdAt: now,
    }
    const thread: Thread = {
      id: threadId,
      ...(project ? { project } : {}),
      botId,
      botName: bot.name,
      title: previous?.title ?? label.slice(0, 80).toWellFormed(),
      pinned: previous?.pinned,
      preview: preview(label),
      source: previous?.source ?? source,
      updatedAt: now,
      running: true,
      turns: [...(previous?.turns ?? []), pending],
    }
    const controller = new AbortController()
    const abort = AbortSignal.any([
      controller.signal,
      this.shutdown.signal,
      deadlineSignal(120000),
      ...(signal ? [signal] : []),
    ])
    if (followUp && this.store.read('followUp', threadId)?.revision !== followUp.revision)
      throw new AgentError('This follow-up changed. Review it again.', 409)
    const account = thread.source === 'web' ? undefined : this.scope.commandAccounts[thread.source]
    const ensureCurrent = () => {
      if (thread.source !== 'web' && this.scope.commandAccounts[thread.source] !== account)
        controller.abort()
      abort.throwIfAborted()
    }
    this.store.commit(
      key,
      { type: 'run.started', thread, files, ...(direct ? { accountKey: direct.accountKey } : {}) },
      ...(followUp ? [{ type: 'followUp.started' as const, id: threadId }] : []),
    )
    this.running.set(runId, {
      controller,
      thread,
      ...(source === 'web' && session && thread.source === 'web'
        ? { queue: { bot, projectVersion: input.projectVersion, signal: abort } }
        : {}),
    })
    followUp?.started()
    let hold: FollowUp['held'] = 'failed'
    try {
      // A subscriber to run.started can bind a replacement account. Check
      // before combining an existing conversation with tasks or memories.
      ensureCurrent()
      const search = this.services.connections.filter((c) => c.available).map((c) => c.id)
      const specialists = (bot.coordinator ? roster : []).filter(
        (candidate) => !candidate.coordinator && this.team.available(candidate),
      )
      const tasks = bot.coordinator
        ? this.scope
            .visibleTasks()
            .filter((t) => !t.done && t.project === project)
            .slice(0, 30)
        : []
      // Legacy clients could append private web turns to a channel chat.
      // Only turns with a unique receipt from this channel can be sent back.
      const admitted =
        direct && previous
          ? new Set(
              this.store.db
                .prepare('SELECT entry FROM turn_work WHERE thread=? AND source=?')
                .all(threadId, source)
                .map((row) => String(row.entry)),
            )
          : undefined
      const history = (previous?.turns ?? [])
        .filter((t) => t.status === 'completed' && (!admitted || admitted.has(t.id)))
        .slice(-10)
        .map((t) => ({ prompt: t.prompt.slice(0, 4000), reply: t.reply.slice(0, 6000) }))
      const learn =
        bot.coordinator && !project && allowLearning && !files
          ? this.memories.prepare(prompt, source, threadId, runId)
          : undefined
      const context: ChatContext = {
        bot,
        ...(project
          ? { projectBrief: { name: projectNames[project], brief: profile?.brief ?? '' } }
          : {}),
        ...(!bot.coordinator && source === 'web' && session ? { projectQuery: prompt } : {}),
        ...(files
          ? { attachments: this.files.forModel(files.attachments, 'thread', threadId) }
          : {}),
        selection: { provider, model },
        prompt,
        threadId,
        runId,
        history,
        memories: bot.coordinator && !project ? this.memories.recall(prompt, history) : [],
        ...(learn?.save ? { learning: true } : {}),
        tasks: tasks.map((t) => t.title),
      }
      if (bot.coordinator) {
        if (source === 'web' && session && thread.source === 'web') {
          context.canSuggestBoard = true
          if (this.services.slackVerification && specialists.some((s) => specialistProject(s.id)))
            context.canSuggestSlackCheck = true
        }
        context.capabilities = { ...this.channels, search }
        context.specialists = specialists.map(({ id, name, role }) => ({ id, name, role }))
        context.taskOwners = tasks.map((task) => ({
          name:
            roster.find((b) => b.id === (task.botId ?? coordinator))?.name ??
            task.botName ??
            'Removed bot',
          status: task.work?.status ?? 'open',
        }))
      }
      let output = ''
      let streamed = false
      ensureCurrent()
      for await (const delta of this.models.generate(context, abort)) {
        ensureCurrent()
        if (!delta) continue
        output += delta
        if (output.length > 64000) throw new Error('Response too large')
        // Hold possible structured proposals until the entire value validates.
        if (streamed) send(delta)
        else if (output.trimStart() && !output.trimStart().startsWith('{')) {
          streamed = true
          send(output)
        }
      }
      ensureCurrent()
      if (!output.trim()) throw new Error('Empty response')
      const suggestion = bot.coordinator ? parseProposal(output) : undefined
      let approval: Approval | undefined
      let boardDraft: Turn['boardDraft']
      let question: Question | undefined
      if (suggestion?.kind === 'clarify') {
        const { title, body, question: label, specialistIds, finish } = suggestion
        if (
          context.canSuggestBoard &&
          specialistIds.every((id) => specialists.some((b) => b.id === id))
        ) {
          question = this.workflows.clarify(threadId, {
            title,
            brief: body,
            specialistIds,
            finish,
            inputs: [label],
            ...(thread.project ? { project: thread.project } : {}),
          })
        }
        output = question ? label : 'Review the project and team in Board before delegating.'
      } else if (suggestion?.kind === 'board') {
        const { specialistIds, title, body } = suggestion
        const selected = specialistIds.map((id) => specialists.find((b) => b.id === id))
        if (!context.canSuggestBoard)
          output = 'Use Board in the paired app to review a team assignment.'
        else if (selected.every((b) => b !== undefined)) {
          boardDraft = {
            id: randomUUID(),
            specialistIds,
            title,
            body,
            ...(project ? { project } : {}),
          }
          output =
            'I suggest ' +
            selected.map(botLabel).join(' and ') +
            ' for this. Review the brief and team before I start.'
        } else output = 'A suggested specialist is unavailable. Choose the team in Board.'
      } else if (suggestion?.kind === 'delegate') {
        const target = specialists.find((b) => b.id === suggestion.botId)
        if (target)
          approval = propose(
            { kind: 'delegate', bot: target, title: suggestion.title },
            source,
            threadId,
          )
        else output = 'That specialist is unavailable. Choose another bot.'
      } else if (project && suggestion?.kind === 'memory') {
        output =
          'Personal memory is off in project chats. Edit the project brief to keep this detail.'
      } else if (suggestion?.kind === 'search' && !search.includes(suggestion.service)) {
        output = 'That search service is not connected on this server.'
      } else if (suggestion) approval = propose(suggestion, source, threadId)
      if (approval && project) approval.project = project
      const reply = approval ? this.review(approval) : output
      if (!streamed) send(reply)
      abort.throwIfAborted()
      const learned = suggestion ? undefined : learn?.save?.()
      const completed: Turn = {
        ...pending,
        status: 'completed',
        reply,
        memoryReviewable: source === 'web' && !suggestion && learn?.review?.() === true,
        ...(approval ? { approvalId: approval.id } : {}),
        ...(boardDraft ? { boardDraft } : {}),
        ...(question ? { questionId: question.id } : {}),
        ...(learned && 'memory' in learned ? { learnedMemoryIds: [learned.memory.id] } : {}),
      }
      const facts: DomainEvent[] = [{ type: 'run.completed', thread: finish(thread, completed) }]
      if (approval) facts.push({ type: 'approval.requested', approval })
      if (question)
        facts.push(...this.workflows.forThread(threadId), { type: 'question.requested', question })
      if (learned) facts.push(learned)
      this.store.commit(null, ...facts)
      hold = suggestion ? 'review' : undefined
      return completed
    } catch {
      const stopped = controller.signal.aborted || signal?.aborted || this.shutdown.signal.aborted
      hold = this.shutdown.signal.aborted ? 'restart' : stopped ? 'stopped' : 'failed'
      const message = stopped
        ? 'Run stopped.'
        : abort.aborted
          ? 'The model timed out.'
          : 'The model could not reply. Check the provider or select another model.'
      const turn: Turn = { ...pending, status: stopped ? 'cancelled' : 'failed', reply: message }
      this.store.commit(null, {
        type: stopped ? 'run.cancelled' : 'run.failed',
        thread: finish(thread, turn),
      })
      throw new AgentError(message, stopped ? 409 : 502)
    } finally {
      this.running.delete(runId)
      this.followUps.finish(threadId, runId, bot, hold)
    }
  }

  async close() {
    this.shutdown.abort()
    this.schedules.close()
    this.workflows.close()
    await this.monitor?.close()
    await Promise.all([
      this.slackInbox.close(),
      this.board.close(),
      this.team.assignments.close(),
      Promise.allSettled(this.work),
    ])
    this.store.close()
  }
}

function finish(thread: Thread, last: Turn): Thread {
  return {
    ...thread,
    preview: preview(last.reply),
    updatedAt: Date.now(),
    running: false,
    turns: [...thread.turns.slice(0, -1), last],
  }
}
