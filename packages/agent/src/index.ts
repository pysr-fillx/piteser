import { randomUUID } from 'node:crypto'
import {
  ask,
  command,
  describeAction,
  id,
  type Ask,
  type ChatContext,
  type Command,
  type MessagingChannels,
  type ProviderInfo,
  type Source,
  type Thread,
  type Turn,
  type Workspace,
} from '@piteser/core'
import { decide, parseProposal, propose } from './actions.ts'
import { DiscussionBoard } from './board.ts'
import type { Connectors } from './connectors.ts'
import { AgentError, Store, type DomainEvent } from './store.ts'

export { AgentError, Store, type DomainEvent, type Notice } from './store.ts'
export { connectors, type Connectors } from './connectors.ts'

export type Models = {
  providers: () => ProviderInfo[]
  generate: (context: ChatContext, signal: AbortSignal) => AsyncIterable<string>
}

export class Agent {
  readonly store: Store
  readonly models: Models
  readonly services: Connectors
  readonly channels: MessagingChannels
  readonly shutdown = new AbortController()
  private readonly board: DiscussionBoard
  private readonly running = new Map<string, { controller: AbortController; thread: Thread }>()
  private readonly work = new Set<Promise<unknown>>()

  constructor(
    store: Store,
    models: Models,
    services: Connectors,
    channels: MessagingChannels = { slack: false, telegram: false },
  ) {
    store.acquireRuntime()
    this.store = store
    this.models = models
    this.services = services
    this.channels = { slack: channels.slack, telegram: channels.telegram }
    this.board = new DiscussionBoard(store, models, this.shutdown.signal)
    // A terminated process cannot confirm a partially completed action.
    for (const approval of store.list('approval')) {
      if (approval.status === 'running')
        store.commit(null, {
          type: 'action.failed',
          approval: {
            ...approval,
            status: 'failed',
            error: 'Interrupted by restart. Submit a new request.',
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

  snapshot(): Workspace {
    return {
      revision: this.store.revision,
      tasks: this.store.list('task'),
      memories: this.store.list('memory'),
      approvals: this.store.list('approval'),
      threads: this.store.summaries(),
      discussions: this.store.discussions(),
      providers: this.models.providers(),
      connections: this.services.connections,
      ...this.channels,
    }
  }

  private track<T>(operation: Promise<T>) {
    this.work.add(operation)
    return operation.finally(() => this.work.delete(operation))
  }

  async dispatch(requestId: string, input: Command, source: Source) {
    const cmd = command.parse(input)
    const key = source + ':' + id.parse(requestId)
    if (this.shutdown.signal.aborted) throw new AgentError('Stopping.', 503)
    if (this.store.has(key)) throw new AgentError('Already processed.', 409)
    const created = { id: randomUUID(), createdAt: Date.now() }
    switch (cmd.type) {
      case 'discussion.create':
      case 'discussion.comment':
      case 'discussion.vote':
      case 'discussion.start':
      case 'discussion.stop':
      case 'discussion.delete':
        return this.board.dispatch(key, cmd, this.running.size)
      case 'task.create':
        this.store.commit(key, {
          type: 'task.created',
          task: { ...created, title: cmd.title, done: false },
        })
        return 'Added task “' + cmd.title + '”.'
      case 'task.set': {
        const task = this.store.read('task', cmd.id)
        if (!task) throw new AgentError('Task not found.', 404)
        this.store.commit(key, { type: 'task.updated', task: { ...task, done: cmd.done } })
        return cmd.done ? 'Task completed.' : 'Task reopened.'
      }
      case 'task.delete':
        this.store.commit(key, { type: 'task.deleted', id: cmd.id })
        return 'Task deleted.'
      case 'memory.save':
        this.store.commit(key, { type: 'memory.saved', memory: { ...created, text: cmd.text } })
        return 'Saved to memory.'
      case 'memory.forget':
        this.store.commit(key, { type: 'memory.forgotten', id: cmd.id })
        return 'Memory removed.'
      case 'lookup.request': {
        const approval = propose({ kind: 'search', service: cmd.service, query: cmd.query }, source)
        this.store.commit(key, { type: 'approval.requested', approval })
        return this.review(approval)
      }
      case 'approval.decide':
        return this.track(
          decide(this.store, this.services, key, cmd.id, cmd.approve, this.shutdown.signal),
        )
      case 'thread.rename':
      case 'thread.pin': {
        const thread = this.store.read('thread', cmd.id)
        if (!thread) throw new AgentError('Conversation not found.', 404)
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
        if (thread?.running) throw new AgentError('Stop this conversation first.', 409)
        const related = this.store.list('approval').filter((a) => a.threadId === cmd.id)
        if (related.some((a) => a.status === 'running'))
          throw new AgentError('Wait for the active request to finish.', 409)
        this.store.commit(
          key,
          { type: 'thread.deleted', id: cmd.id },
          ...related.map((a): DomainEvent => ({ type: 'approval.deleted', id: a.id })),
        )
        return 'Conversation deleted.'
      }
      case 'run.cancel': {
        const active = this.running.get(cmd.id)
        if (!active || active.controller.signal.aborted)
          throw new AgentError('This run has already stopped.', 409)
        this.store.commit(key, { type: 'run.stop_requested', thread: active.thread })
        active.controller.abort()
        return 'Run stopped.'
      }
    }
  }

  private review(approval: ReturnType<typeof propose>) {
    return `${describeAction(approval.action)}\nReview in Approvals, or reply “approve ${approval.id.slice(0, 8)}” or “deny ${approval.id.slice(0, 8)}”.`
  }

  run(input: Ask, source: Source, send: (delta: string) => void, signal?: AbortSignal) {
    return this.track(this.generate(ask.parse(input), source, send, signal))
  }

  private async generate(
    input: Ask,
    source: Source,
    send: (delta: string) => void,
    signal?: AbortSignal,
  ) {
    const { threadId, runId, prompt, provider, model } = input
    if (signal?.aborted) throw new AgentError('Run stopped.', 409)
    const selected = this.models.providers().find((p) => p.id === provider)
    if (!selected?.available || !selected.models.includes(model))
      throw new AgentError('Choose an available model.', 422)
    const key = source + ':' + runId
    if (this.store.has(key)) throw new AgentError('Already processed.', 409)
    if (this.running.size + this.board.running >= 4)
      throw new AgentError('Too many simultaneous runs.', 429)
    if (this.shutdown.signal.aborted) throw new AgentError('Stopping.', 503)
    const now = Date.now()
    const previous = this.store.read('thread', threadId)
    if (previous?.running || this.running.has(runId))
      throw new AgentError('A reply is already in progress.', 409)
    const pending: Turn = {
      id: runId,
      prompt,
      reply: '',
      status: 'running',
      provider,
      model,
      createdAt: now,
    }
    const thread: Thread = {
      id: threadId,
      title: previous?.title ?? prompt.slice(0, 80),
      pinned: previous?.pinned,
      preview: preview(prompt),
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
    this.store.commit(key, { type: 'run.started', thread })
    this.running.set(runId, { controller, thread })
    try {
      const search = this.services.connections.filter((c) => c.available).map((c) => c.id)
      const context: ChatContext = {
        capabilities: { ...this.channels, search },
        selection: { provider, model },
        prompt,
        threadId,
        runId,
        history: (previous?.turns ?? [])
          .filter((t) => t.status === 'completed')
          .slice(-10)
          .map((t) => ({ prompt: t.prompt.slice(0, 4000), reply: t.reply.slice(0, 6000) })),
        memories: this.store
          .list('memory')
          .slice(0, 25)
          .map((m) => m.text),
        tasks: this.store
          .list('task')
          .filter((t) => !t.done)
          .slice(0, 30)
          .map((t) => t.title),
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
      const suggestion = parseProposal(output)
      const unavailable = suggestion?.kind === 'search' && !search.includes(suggestion.service)
      const approval =
        suggestion && !unavailable ? propose(suggestion, source, threadId) : undefined
      if (unavailable) output = 'That search service is not connected on this server.'
      const reply = approval ? this.review(approval) : output
      if (!streamed) send(reply)
      const completed: Turn = {
        ...pending,
        status: 'completed',
        reply,
        ...(approval ? { approvalId: approval.id } : {}),
      }
      const facts: DomainEvent[] = [{ type: 'run.completed', thread: finish(thread, completed) }]
      if (approval) facts.push({ type: 'approval.requested', approval })
      this.store.commit(null, ...facts)
      return completed
    } catch {
      const stopped = controller.signal.aborted || signal?.aborted || this.shutdown.signal.aborted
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
    }
  }

  async close() {
    this.shutdown.abort()
    await Promise.all([this.board.close(), Promise.allSettled(this.work)])
    this.store.close()
  }
}

function preview(text: string) {
  return text.replace(/\s+/g, ' ').trim().slice(0, 120).toWellFormed()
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
