import type { SlackInbox } from './mentions.ts'
import type { Store } from './store.ts'
import { hiddenOwners } from './direct-owners.ts'
import { accountKey, commandSources, type DirectSource } from './task-commands.ts'

// A private workspace can outlive a Slack installation or Telegram bot.
// Bindings can change without a journal write. Query the current account
// whenever a caller opens a record, makes a decision or starts new work.
export class WorkspaceScope {
  private readonly store: Store
  private readonly slackInbox: Pick<SlackInbox, 'visibilityKey' | 'hiddenBriefs' | 'snapshot'>
  private readonly changed: () => void
  private readonly directAccounts: Partial<
    Record<DirectSource['source'], { key: string; bound: boolean }>
  > = {}

  constructor(store: Store, slackInbox: SlackInbox, changed: () => void) {
    this.store = store
    this.slackInbox = slackInbox
    this.changed = changed
  }

  bindDirectAccount(source: DirectSource['source'], key: string, via: 'adapter' | 'message') {
    // A delayed message cannot replace the currently authenticated adapter.
    if (source === 'slack' && this.slackInbox.visibilityKey)
      return this.commandAccounts.slack === key
    const current = this.directAccounts[source]
    if (via === 'message' && current?.bound) return current.key === key
    this.directAccounts[source] = { key, bound: via === 'adapter' }
    if (current?.key !== key) this.changed()
    return true
  }

  get commandAccounts() {
    // A bound Slack installation is authoritative, including a change of
    // owner without a new DM. Adapters without a transport authenticate DMs.
    const slack = this.slackInbox.visibilityKey
    return {
      slack: slack ? accountKey(slack) : this.directAccounts.slack?.key,
      telegram: this.directAccounts.telegram?.key,
    }
  }

  hiddenThreads(requireBinding = false): ReadonlySet<string> {
    return hiddenOwners(this.store.db, 'thread', this.commandAccounts, requireBinding)
  }

  commands(threads = this.hiddenThreads(), requireBinding = false) {
    return commandSources(this.store.db, this.commandAccounts, threads, requireBinding)
  }

  hiddenDiscussions(threads = this.hiddenThreads()): ReadonlySet<string> {
    const hidden = new Set(this.slackInbox.hiddenBriefs())
    if (threads.size) {
      const handoffs = this.store.db.prepare(`
        SELECT owner_id FROM turn_work WHERE owner_kind='discussion'
          AND thread IN (SELECT value FROM json_each(?))
      `)
      for (const row of handoffs.iterate(JSON.stringify([...threads])))
        hidden.add(String(row.owner_id))
    }
    return hidden
  }

  // Reading local history while disconnected is different from granting
  // an automatic trigger permission to consume an authenticated event.
  hiddenTriggers(kind: 'task' | 'discussion') {
    const threads = this.hiddenThreads(true)
    return kind === 'task' ? this.commands(threads, true).hidden : this.hiddenDiscussions(threads)
  }

  canRead(kind: 'thread' | 'discussion', id: string) {
    return !(kind === 'thread' ? this.hiddenThreads() : this.hiddenDiscussions()).has(id)
  }

  discussions(briefs = this.hiddenDiscussions()) {
    return this.store.discussions().filter((post) => !briefs.has(post.id))
  }

  visibleApprovals(hidden = this.hiddenThreads(), hiddenTasks = this.commands(hidden).hidden) {
    const approvals = hiddenOwners(this.store.db, 'approval', this.commandAccounts)
    return this.store
      .list('approval')
      .filter(
        (item) =>
          !approvals.has(item.id) &&
          (!item.threadId || !hidden.has(item.threadId)) &&
          (!item.taskId || !hiddenTasks.has(item.taskId)),
      )
  }

  hiddenMemories(threads = this.hiddenThreads()): ReadonlySet<string> {
    const hidden = hiddenOwners(this.store.db, 'memory', this.commandAccounts)
    if (threads.size) {
      const rows = this.store.db
        .prepare(`
        SELECT id FROM entities WHERE kind='memory'
          AND data->>'$.learned.threadId' IN (SELECT value FROM json_each(?))
      `)
        .iterate(JSON.stringify([...threads]))
      for (const row of rows) hidden.add(String(row.id))
    }
    return hidden
  }

  visibleMemories(threads = this.hiddenThreads()) {
    const hidden = this.hiddenMemories(threads)
    return this.store.list('memory').filter((item) => !hidden.has(item.id))
  }

  visibleTasks({ hidden } = this.commands()) {
    return this.store
      .list('task')
      .filter(({ id }) => !hidden.has(id))
      .map((task) => {
        if (!task.dependsOn?.some((id) => hidden.has(id))) return task
        const dependsOn = task.dependsOn.filter((id) => !hidden.has(id))
        return {
          ...task,
          dependsOn,
          unavailableDependencyCount: task.dependsOn.length - dependsOn.length,
        }
      })
  }

  snapshot(hidden = this.hiddenThreads()) {
    const briefs = this.hiddenDiscussions(hidden)
    const commands = this.commands(hidden)
    const discussions = this.discussions(briefs)
    const slack = this.slackInbox.snapshot(discussions)
    // The paired review renders screened earlier text. Only the routing
    // domain needs the fingerprints and offsets used to reconcile history.
    if (slack.slackRequests)
      slack.slackRequests = slack.slackRequests.map(({ routing: _internal, ...request }) => request)
    const tasks = this.visibleTasks(commands)
    const approvals = this.visibleApprovals(hidden, commands.hidden)
    const targets = new Set([
      ...tasks.map(({ id }) => 'task:' + id),
      ...approvals.map(({ id }) => 'approval:' + id),
      ...(slack.slackRequests ?? []).map(({ id }) => 'mention:' + id),
    ])
    return {
      tasks,
      memories: this.visibleMemories(hidden),
      approvals,
      inbox: this.store.list('inbox').filter(({ id }) => targets.has(id)),
      threads: this.store.summaries().filter(({ id }) => !hidden.has(id)),
      unread: this.store
        .list('unread')
        .filter(({ kind, id }) => !(kind === 'thread' ? hidden : briefs).has(id)),
      followUps: this.store.list('followUp').filter(({ id }) => !hidden.has(id)),
      discussions,
      ...slack,
    }
  }
}
