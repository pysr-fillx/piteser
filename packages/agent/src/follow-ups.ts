import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Ask, Bot, Command, FollowUp, Thread } from '@piteser/core'
import type { Models } from './index.ts'
import { AgentError, type Store } from './store.ts'

type Operation = Extract<Command, { type: `followUp.${string}` }>
type Reason = NonNullable<FollowUp['held']>
type Start = (input: Ask, session: string, revision: string) => Promise<void>
type Active = { bot: Bot; projectVersion?: string | undefined; signal: AbortSignal }

// Only the prompt and routing metadata survive a restart. The live device
// check and the agent instructions that authorized it stay in this process.
export class FollowUps {
  private readonly store: Store
  private readonly models: Models
  private readonly start: Start
  private readonly permissions = new Map<string, { session: string; active: () => boolean }>()

  constructor(store: Store, models: Models, start: Start) {
    this.store = store
    this.models = models
    this.start = start
    for (const item of store.list('followUp')) {
      if (!item.held) this.hold(item, 'restart')
    }
  }

  dispatch(
    requestId: string,
    cmd: Operation,
    session: string,
    active: () => boolean,
    running?: Active,
  ) {
    const key = 'web:' + requestId
    const thread = this.store.read('thread', cmd.id)
    if (!thread || thread.source !== 'web')
      throw new AgentError('Open a private chat to queue a message.', 409)
    const current = this.store.read('followUp', cmd.id)
    if (cmd.type === 'followUp.queue') {
      const turn = thread.turns.at(-1)
      if (current)
        throw new AgentError('A follow-up already exists. Edit it or cancel it first.', 409)
      if (
        !running ||
        running.signal.aborted ||
        !thread.running ||
        turn?.status !== 'running' ||
        turn.id !== cmd.after
      )
        throw new AgentError('The reply ended. Review your draft before sending.', 409)
      const item: FollowUp = {
        id: thread.id,
        after: turn.id,
        revision: randomUUID(),
        prompt: cmd.prompt,
        provider: turn.provider,
        model: turn.model,
        botId: running.bot.id,
        botName: running.bot.name,
        ...(thread.project
          ? { project: thread.project, projectVersion: running.projectVersion }
          : {}),
      }
      this.store.commit(key, { type: 'followUp.queued', followUp: item })
      this.permissions.set(item.id, { session, active })
      return 'Follow-up queued.'
    }
    if (!current || current.revision !== cmd.revision)
      throw new AgentError('This follow-up changed. Review it again.', 409)
    if (cmd.type === 'followUp.cancel') {
      this.store.commit(key, { type: 'followUp.cancelled', id: cmd.id })
      this.permissions.delete(cmd.id)
      return 'Follow-up removed.'
    }
    if (cmd.type === 'followUp.edit') {
      this.store.commit(key, {
        type: 'followUp.edited',
        followUp: { ...current, revision: randomUUID(), prompt: cmd.prompt },
      })
      if (!current.held) this.permissions.set(cmd.id, { session, active })
      return 'Follow-up updated.'
    }
    if (!current.held || thread.running) throw new AgentError('Wait for this reply to finish.', 409)
    if (this.problem(thread, current, cmd.expectedBot, cmd.projectVersion))
      throw new AgentError('Review the current agent, model and project before trying again.', 409)
    return this.send({ ...current, projectVersion: cmd.projectVersion }, session, requestId).then(
      () => 'Follow-up started.',
    )
  }

  private problem(thread: Thread, item: FollowUp, bot: Bot, version?: string): Reason | undefined {
    if (
      thread.source !== 'web' ||
      (thread.botId ?? 'piteser') !== item.botId ||
      !isDeepStrictEqual(this.store.read('bot', item.botId), bot)
    )
      return 'bot'
    const current = thread.project
      ? (this.store.read('project', thread.project)?.version ?? 'initial')
      : undefined
    if (thread.project !== item.project || version !== current) return 'project'
    if (
      !this.models
        .providers()
        .some((p) => p.id === item.provider && p.available && p.models.includes(item.model))
    )
      return 'model'
  }

  private hold(item: FollowUp, held: Reason) {
    if (this.store.read('followUp', item.id)?.revision !== item.revision) return
    this.store.commit(null, {
      type: 'followUp.held',
      followUp: { ...item, held, revision: randomUUID() },
    })
  }

  private send(item: FollowUp, session: string, runId: string) {
    return this.start(
      {
        threadId: item.id,
        runId,
        prompt: item.prompt,
        botId: item.botId,
        provider: item.provider,
        model: item.model,
        ...(item.project ? { project: item.project, projectVersion: item.projectVersion } : {}),
      },
      session,
      item.revision,
    )
  }

  // A failed preflight keeps the text for an explicit retry. Once the next
  // turn starts, it owns the prompt and its normal failure/stop lifecycle.
  finish(threadId: string, runId: string, bot: Bot, reason?: Reason) {
    const permission = this.permissions.get(threadId)
    if (!permission) return
    this.permissions.delete(threadId)
    const item = this.store.read('followUp', threadId)
    if (!item || item.held || item.after !== runId) return
    if (reason) return this.hold(item, reason)
    if (!permission.active()) return this.hold(item, 'permission')
    const thread = this.store.read('thread', threadId)
    const last = thread?.turns.at(-1)
    if (!thread || thread.running || last?.id !== runId || last.status !== 'completed')
      return this.hold(item, 'failed')
    if (
      this.store
        .list('approval')
        .some(
          (a) => a.threadId === threadId && (a.status === 'running' || a.status === 'pending'),
        ) ||
      this.store.list('question').some((q) => q.threadId === threadId)
    )
      return this.hold(item, 'review')
    const problem = this.problem(thread, item, bot, item.projectVersion)
    if (problem) return this.hold(item, problem)
    void this.send(item, permission.session, randomUUID()).catch(() => this.hold(item, 'busy'))
  }
}
