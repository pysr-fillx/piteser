import { randomUUID } from 'node:crypto'
import { projectSpecialists } from '@piteser/core'
import type { Approval, Bot, ProviderInfo, Source, Task, TeamCommand } from '@piteser/core'
import type { Models } from './index.ts'
import { AgentError, type DomainEvent, type Store } from './store.ts'
import { archive, Assignments, busy } from './work.ts'

export const coordinator = 'piteser'

function defaults(providers: ProviderInfo[]): Bot[] {
  const route =
    providers.find((p) => p.available && p.models.includes(p.defaultModel)) ?? providers[0]
  const model = { provider: route?.id ?? 'cod', model: route?.defaultModel ?? 'gpt-6.3-astra' }
  return [
    {
      ...model,
      id: coordinator,
      coordinator: true,
      name: 'Piteser',
      role: 'Help the owner organize tasks and choose specialists.',
    },
    {
      ...model,
      id: 'planner',
      coordinator: false,
      name: 'Planner',
      role: 'Turn an objective into practical steps, milestones and open questions.',
    },
    {
      ...model,
      id: 'reviewer',
      coordinator: false,
      name: 'Reviewer',
      role: 'Check assumptions, identify risks and suggest improvements.',
    },
  ]
}

function normalize(name: string) {
  return name.normalize('NFKC').toLowerCase()
}

function createTask(title: string, bot: Bot): Task {
  return {
    id: randomUUID(),
    createdAt: Date.now(),
    title,
    done: false,
    botId: bot.id,
    botName: bot.name,
  }
}

export class Team {
  private readonly store: Store
  private readonly models: Models
  readonly assignments: Assignments

  constructor(store: Store, models: Models, shutdown: AbortSignal, enableProjects = false) {
    this.store = store
    this.models = models
    const initial = defaults(models.providers())
    store.seedBots(initial)
    if (enableProjects) {
      // Upgrade existing teams without taking over a matching user-created
      // handle. The journal receipt survives edits, deletion and restarts.
      const saved = this.list()
      const { provider, model } = initial[0]!
      for (const { id, name, role } of projectSpecialists) {
        const key = 'specialist.install:' + id
        if (saved.length >= 24 || store.has(key)) continue
        if (saved.some((b) => b.id === id || normalize(b.name) === normalize(name))) continue
        const bot = { id, name, role, provider, model, coordinator: false }
        store.commit(key, { type: 'bot.created', bot })
        saved.push(bot)
      }
    }
    this.assignments = new Assignments(store, models, shutdown)
  }

  list() {
    return this.store
      .list('bot')
      .sort((a, b) => Number(b.coordinator) - Number(a.coordinator) || a.name.localeCompare(b.name))
  }

  get(id: string) {
    const bot = this.store.read('bot', id)
    if (!bot) throw new AgentError('This bot is no longer available. Choose another bot.', 404)
    return bot
  }

  available(bot: Bot) {
    return this.models
      .providers()
      .some((p) => p.available && p.id === bot.provider && p.models.includes(bot.model))
  }

  private checkModel(bot: Bot) {
    if (!this.available(bot))
      throw new AgentError('Choose an available model for ' + bot.name + '.', 422)
  }

  private save(key: string, cmd: Extract<TeamCommand, { type: 'bot.create' | 'bot.update' }>) {
    const existing = cmd.type === 'bot.update' ? this.get(cmd.id) : undefined
    const all = this.list()
    if (existing?.coordinator && cmd.name !== 'Piteser')
      throw new AgentError('The coordinator is always named Piteser.', 409)
    if (!existing && all.length >= 24) throw new AgentError('You can have up to 24 bots.', 409)
    if (all.some((b) => b.id !== existing?.id && normalize(b.name) === normalize(cmd.name)))
      throw new AgentError('Choose a unique bot name.', 409)
    const bot: Bot = {
      id: existing?.id ?? randomUUID(),
      name: cmd.name,
      role: cmd.role,
      coordinator: existing?.coordinator ?? false,
      provider: cmd.provider,
      model: cmd.model,
    }
    this.checkModel(bot)
    this.store.commit(key, { type: existing ? 'bot.updated' : 'bot.created', bot })
    return bot.name + (existing ? ' updated.' : ' added.')
  }

  private specialist(id: string, running: number, expected?: Bot) {
    const bot = this.store.read('bot', id)
    if (
      expected &&
      (!bot ||
        bot.id !== expected.id ||
        bot.name !== expected.name ||
        bot.role !== expected.role ||
        bot.provider !== expected.provider ||
        bot.model !== expected.model ||
        bot.coordinator !== expected.coordinator)
    )
      throw new AgentError('The recipient changed. Review the bot and task again.', 409)
    if (!bot) throw new AgentError('This bot is no longer available. Choose another bot.', 404)
    if (bot.coordinator) throw new AgentError('Assign this task to a specialist first.', 409)
    this.checkModel(bot)
    if (running + this.assignments.running >= 4)
      throw new AgentError('Too many simultaneous runs.', 429)
    return bot
  }

  approve(key: string, source: Source, approval: Approval, confirmed: boolean, running: number) {
    const action = approval.action
    if (action.kind !== 'delegate' || (source === 'web' && !confirmed))
      throw new AgentError(
        'Update Piteser and review the recipient before approving this delegation.',
        409,
      )
    const bot = this.specialist(action.bot.id, running, action.bot)
    return this.assignments.start(
      key,
      source,
      createTask(action.title, this.get(coordinator)),
      bot,
      true,
      approval,
    )
  }

  dispatch(key: string, cmd: TeamCommand, source: Source, running: number) {
    switch (cmd.type) {
      case 'bot.create':
      case 'bot.update':
        return this.save(key, cmd)
      case 'bot.delete': {
        const bot = this.get(cmd.id)
        if (bot.coordinator) throw new AgentError('Piteser cannot be removed.', 409)
        if (this.store.list('task').some((task) => task.botId === bot.id && !task.done))
          throw new AgentError(
            'Reassign or complete this bot’s open tasks before removing it.',
            409,
          )
        if (this.store.summaries().some((room) => room.botId === bot.id && room.running))
          throw new AgentError('Wait for this bot to finish replying.', 409)
        this.store.commit(key, { type: 'bot.deleted', id: cmd.id })
        return bot.name + ' removed.'
      }
      case 'task.create':
        this.store.commit(key, {
          type: 'task.created',
          task: createTask(cmd.title, this.get(cmd.botId ?? coordinator)),
        })
        return 'Added task “' + cmd.title + '”.'
      case 'task.delegate': {
        const bot = this.specialist(cmd.botId, running, cmd.expectedBot)
        return this.assignments.start(
          key,
          source,
          createTask(cmd.title, this.get(coordinator)),
          bot,
          true,
        )
      }
    }
    const task = this.store.read('task', cmd.id)
    if (!task) throw new AgentError('Task not found.', 404)
    if (cmd.type === 'task.stop') return this.assignments.stop(key, task)
    if (busy(task)) throw new AgentError('Stop the assigned work before changing this task.', 409)
    switch (cmd.type) {
      case 'task.run': {
        if (task.done) throw new AgentError('Reopen this task before running it.', 409)
        const bot = this.specialist(task.botId ?? coordinator, running, cmd.expectedBot)
        return this.assignments.start(key, source, task, bot, false)
      }
      case 'task.assign': {
        if (task.done) throw new AgentError('Reopen this task before assigning it.', 409)
        const bot = this.get(cmd.botId)
        const assigned = task.botId === bot.id ? task : archive(task)
        this.store.commit(key, {
          type: 'task.assigned',
          task: { ...assigned, botId: bot.id, botName: bot.name },
        })
        return 'Assigned “' + task.title + '” to ' + bot.name + '.'
      }
      case 'task.set':
        this.store.commit(key, { type: 'task.updated', task: { ...task, done: cmd.done } })
        return cmd.done ? 'Task completed.' : 'Task reopened.'
      case 'task.delete': {
        const related = this.store.list('approval').filter((a) => a.taskId === task.id)
        this.store.commit(
          key,
          { type: 'task.deleted', id: task.id },
          ...related.map((a): DomainEvent => ({ type: 'approval.deleted', id: a.id })),
        )
        return 'Task deleted.'
      }
    }
  }
}
