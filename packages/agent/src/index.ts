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
import { resultKey, searchHistory } from './continuity.ts'
import type { HistoryQuery } from '@piteser/core'
import type { Connectors } from './connectors.ts'
import { checkSupport, type Files } from './files.ts'
import { SlackInbox } from './mentions.ts'
import { updateInbox } from './inbox.ts'
import { readTimeline, withTimeline } from './timeline.ts'
import { SlackMonitor } from './slack-monitor.ts'
import { PersonalMemory } from './memories.ts'
import { FollowUps } from './follow-ups.ts'
import { AgentError, Store, preview, type DomainEvent } from './store.ts'
import { coordinator, Team } from './team.ts'

export { AgentError, Store, type DomainEvent, type Notice } from './store.ts'
export { connectors, type Connectors } from './connectors.ts'
export { projectResearch, type ResearchSource } from './research.ts'
export { taskReport } from './work.ts'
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
    this.store = store
    this.files = store.files
    this.models = withProjects(withTimeline(models, store.db), services.specialists)
    this.services = services
    this.channels = { slack: channels.slack, telegram: channels.telegram }
    this.memories = new PersonalMemory(store)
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
    this.board = new DiscussionBoard(store, this.models, this.shutdown.signal, services)
    this.team = new Team(store, this.models, this.shutdown.signal, Boolean(services.specialists))
    this.workflows = new Workflows(store, services, this.board)
    this.schedules = new Schedules(store, this.workflows)
    const maintainer = services.specialists?.scopes['cashmine-maintainer']
    this.slackInbox = new SlackInbox(
      store,
      this.shutdown.signal,
      (request) => this.board.fromSlack(request, this.running.size + this.team.assignments.running),
      services.research,
      models,
      !!(maintainer?.privateResearch && (maintainer.github || maintainer.aws)),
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

  snapshot(): Workspace {
    const discussions = this.store.discussions()
    const projects = this.store.list('project')
    return {
      revision: this.store.revision,
      projects,
      bots: this.team.list(),
      ...this.workflows.snapshot(),
      schedules: this.store.list('schedule'),
      ...(this.services.specialists ? { specialistScopes: this.services.specialists.scopes } : {}),
      ...(this.services.slackVerification ? { slackVerificationEnabled: true } : {}),
      tasks: this.store.list('task'),
      memories: this.store.list('memory'),
      automaticMemory: this.memories.automatic,
      memoryHistory: true,
      memoryConflicts: this.memories.conflicts(),
      approvals: this.store.list('approval'),
      inbox: this.store.list('inbox'),
      threads: this.store.summaries(),
      unread: this.store.list('unread'),
      followUps: this.store.list('followUp'),
      discussions,
      providers: this.models.providers(),
      connections: this.services.connections,
      ...this.channels,
      ...this.slackInbox.snapshot(discussions),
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
    return readTimeline(this.store.db, before)
  }

  private track<T>(operation: Promise<T>) {
    this.work.add(operation)
    return operation.finally(() => this.work.delete(operation))
  }

  async dispatch(
    requestId: string,
    input: Command,
    source: Source,
    session?: string,
    active: () => boolean = () => true,
  ) {
    const cmd = command.parse(input)
    const key = source + ':' + id.parse(requestId)
    if (this.shutdown.signal.aborted) throw new AgentError('Stopping.', 503)
    if (this.store.has(key)) throw new AgentError('Already processed.', 409)
    switch (cmd.type) {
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
        if (
          (source !== 'web' || !session) &&
          (cmd.type === 'task.dependencies' ||
            (cmd.type === 'task.create' && cmd.dependsOn?.length))
        )
          throw new AgentError('Change dependencies in the paired app.', 403)
        if (
          (source !== 'web' || !session) &&
          (('project' in cmd && cmd.project) ||
            ('id' in cmd &&
              cmd.type.startsWith('task.') &&
              this.store.read('task', cmd.id)?.project))
        )
          throw new AgentError('Manage project tasks in the paired app.', 403)
        return this.team.dispatch(key, cmd, source, this.running.size + this.board.running)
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
        return this.memories.dispatch(key, cmd)
      case 'lookup.request': {
        const approval = propose({ kind: 'search', service: cmd.service, query: cmd.query }, source)
        this.store.commit(key, { type: 'approval.requested', approval })
        return this.review(approval)
      }
      case 'approval.decide':
        if ((source !== 'web' || !session) && this.store.read('approval', cmd.id)?.project)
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
          ),
        )
      case 'thread.rename':
      case 'thread.pin': {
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
        if (!active || active.controller.signal.aborted)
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
    source: Source,
    send: (delta: string) => void,
    signal?: AbortSignal,
    session?: string,
    allowLearning = true,
  ) {
    return this.track(this.generate(ask.parse(input), source, send, signal, session, allowLearning))
  }

  private async generate(
    input: Ask,
    source: Source,
    send: (delta: string) => void,
    signal: AbortSignal | undefined,
    session: string | undefined,
    allowLearning: boolean,
    followUp?: { revision: string; started: () => void },
  ) {
    const { threadId, runId, prompt, provider, model } = input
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
      AbortSignal.timeout(120000),
      ...(signal ? [signal] : []),
    ])
    if (followUp && this.store.read('followUp', threadId)?.revision !== followUp.revision)
      throw new AgentError('This follow-up changed. Review it again.', 409)
    this.store.commit(
      key,
      { type: 'run.started', thread, files },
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
      const search = this.services.connections.filter((c) => c.available).map((c) => c.id)
      const specialists = (bot.coordinator ? roster : []).filter(
        (candidate) => !candidate.coordinator && this.team.available(candidate),
      )
      const tasks = bot.coordinator
        ? this.store
            .list('task')
            .filter((t) => !t.done && t.project === project)
            .slice(0, 30)
        : []
      const history = (previous?.turns ?? [])
        .filter((t) => t.status === 'completed')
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
      for await (const delta of this.models.generate(context, abort)) {
        abort.throwIfAborted()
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
      abort.throwIfAborted()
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
