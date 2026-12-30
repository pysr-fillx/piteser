import { createHash } from 'node:crypto'
import {
  AgentError,
  accountKey,
  recordDirectReply,
  taskReport,
  type Agent,
  type ReplyObserver,
} from '@piteser/agent'
import { describeAction, taskGraph, type Command, type Source } from '@piteser/core'
import { ZodError } from 'zod'

export type Channel = {
  start(): Promise<void>
  stop(): Promise<void>
}

// Adapters authenticate the owner and handle public messages themselves.
// No original event, credential or reply destination enters the agent.
export type DirectMessage = Readonly<{
  source: Exclude<Source, 'web'>
  account: readonly [string, ...string[]]
  conversation: readonly [string, ...string[]]
  deliveryId: string
  text: string
  allowLearning?: boolean
}>
export type ChannelHandler = ((
  message: DirectMessage,
  signal?: AbortSignal,
  capture?: (observe: ReplyObserver) => void,
) => Promise<string | null>) & {
  bindAccount?: (source: DirectMessage['source'], account: DirectMessage['account']) => void
}

const help = [
  'Ask with “ask <prompt>” (Codex) or choose “cod”, “codeo” or “claude” before your prompt.',
  'Tasks • task <title>, tasks, done <id>',
  'Team • bots, delegate <bot> <work>, assign <id> <bot>',
  'Specialists • work <id>, stop <id>, report <id>',
  'Memory • remember <text>, memories [search], forget <id>, memory on/off',
  'Request a search • github, notion or gmail followed by a query',
  'Review • approvals, approve <id>, deny <id>',
  'Use at least 8 characters of an ID.',
].join('\n')

// Preserve component boundaries and keep transport IDs out of persisted metadata.
export function stableId(
  source: DirectMessage['source'],
  account: DirectMessage['account'],
  key: string | DirectMessage['conversation'],
) {
  return createHash('sha256')
    .update(JSON.stringify([source, account, key]))
    .digest('hex')
}

function resolveId(items: { id: string }[], prefix: string) {
  if (prefix.length < 8) throw new AgentError('Enter at least 8 characters of the ID.')
  const matches = items.filter(({ id }) => id.startsWith(prefix.toLowerCase()))
  if (matches.length > 1) throw new AgentError('Several IDs match. Enter more characters.')
  const match = matches[0]
  if (!match) throw new AgentError('No matching ID. Check the list and try again.')
  return match.id
}

const more = '… Open Piteser to see more.'

// Never show a partial action alongside its approval ID. Resolve collisions
// against the entire collection, including decisions that are no longer pending.
function listing<T extends { id: string }>(
  items: T[],
  empty: string,
  line: (item: T, id: string) => string | undefined,
) {
  const counts = new Map<string, number>()
  for (const { id } of items) {
    const prefix = id.slice(0, 8)
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1)
  }
  let text = ''
  for (const item of items) {
    const prefix = item.id.slice(0, 8)
    const entry = line(item, counts.get(prefix) === 1 ? prefix : item.id)
    if (!entry) continue
    if (text.length + entry.length > 3900) return text + more
    text += entry + '\n'
  }
  return text.trimEnd() || empty
}

export function createChannelHandler(agent: Agent): ChannelHandler {
  const handle: ChannelHandler = async (
    { source, account, conversation, deliveryId, text, allowLearning },
    signal,
    capture,
  ) => {
    if (
      signal?.aborted ||
      !account.length ||
      !conversation.length ||
      [...account, ...conversation, deliveryId].some((part) => !part.trim())
    )
      return null
    const key = accountKey(JSON.stringify(account))
    if (!agent.scope.bindDirectAccount(source, key, 'message')) return null
    const requestId = stableId(source, account, deliveryId)
    if (agent.store.has(source + ':' + requestId)) return null
    const match = /^\/?([a-z]+)(?:\s+([\s\S]+))?$/i.exec(text.trim())
    const verb = match?.[1]?.toLowerCase()
    const arg = match?.[2]?.trim() ?? ''
    const direct = { source, accountKey: key, threadId: stableId(source, account, conversation) }
    const dispatch = async (command: Command) => {
      const response = await agent.dispatch(requestId, command, direct)
      return agent.scope.commandAccounts[source] === key ? response : null
    }
    // Project work can only be opened from paired clients. Keep project
    // names, task instructions and approval text out of channel replies.
    const tasks = () => agent.scope.visibleTasks().filter((task) => !task.project)
    const approvals = () => agent.scope.visibleApprovals().filter((item) => !item.project)
    const botId = (handle: string) => {
      const name = handle.replace(/^@/, '').normalize('NFKC').toLowerCase()
      const bot = agent.store
        .list('bot')
        .find((b) => b.name.normalize('NFKC').toLowerCase() === name)
      if (!bot) throw new AgentError('No bot with this name. Send “bots” for the list.')
      return bot.id
    }
    const task = (prefix: string) => {
      const taskId = resolveId(tasks(), prefix)
      return agent.store.read('task', taskId)!
    }
    const chat = async (prompt: string, provider: 'cod' | 'codeo' | 'claude', model: string) => {
      const { threadId } = direct
      const turn = await agent.run(
        { runId: requestId, threadId, prompt, provider, model, botId: 'piteser' },
        direct,
        () => {},
        signal,
        undefined,
        allowLearning,
      )
      // Do not begin a new send after the adapter has changed accounts.
      // An acknowledgement for a send already in flight still belongs to it.
      if (agent.scope.commandAccounts[source] !== key) return null
      // Only a committed chat turn can acquire a receipt. Static checks and
      // command acknowledgments never claim model or message delivery.
      capture?.(
        (status) =>
          (status !== 'sending' || agent.scope.commandAccounts[source] === key) &&
          recordDirectReply(agent.store, { id: requestId, source, threadId }, status),
      )
      if (!turn.learnedMemoryIds?.length) return turn.reply
      // Keep the receipt separate from conversation history and visible even
      // when the transport needs to truncate a long model reply.
      const receipt = '\n\nSaved to memory · Manage with “memories” or pause with “memory off”.'
      return turn.reply.length + receipt.length <= 4000
        ? turn.reply + receipt
        : turn.reply.slice(0, 3800).toWellFormed() + '\n' + more + receipt
    }

    try {
      if (allowLearning === false && ['memory', 'remember', 'forget'].includes(verb ?? ''))
        return 'Send memory commands as a separate plain text message.'
      if (verb === 'memory' && /^(?:on|off)$/i.test(arg))
        return await dispatch({ type: 'memory.automatic', enabled: arg.toLowerCase() === 'on' })
      switch (verb) {
        case 'ping':
          return 'Pong!'
        case 'help':
        case 'start':
          return source === 'slack' ? 'Send a DM to chat with Piteser.\n' + help : help
        case 'ask':
        case 'cod':
        case 'codeo':
        case 'claude': {
          const provider = verb === 'ask' ? 'cod' : verb
          const model = agent.models.providers().find((p) => p.id === provider)
          if (!model?.available) return 'That provider is unavailable. Choose another provider.'
          return await chat(arg, provider, model.defaultModel)
        }
        case 'bots': {
          const providers = agent.models.providers()
          return agent.store
            .list('bot')
            .sort(
              (a, b) =>
                Number(b.coordinator) - Number(a.coordinator) || a.name.localeCompare(b.name),
            )
            .map((bot) => {
              const online = providers.some(
                (p) => p.id === bot.provider && p.available && p.models.includes(bot.model),
              )
              return [
                bot.name,
                bot.coordinator ? 'Coordinator' : 'Specialist',
                bot.provider,
                bot.model,
                ...(online ? [] : ['Unavailable']),
              ].join(' · ')
            })
            .join('\n')
        }
        case 'delegate': {
          const parts = /^(\S+)\s+([\s\S]+)$/.exec(arg)
          if (!parts) return 'Use “delegate <bot> <work>”.'
          return await dispatch({
            type: 'task.delegate',
            botId: botId(parts[1]!),
            title: parts[2]!,
          })
        }
        case 'assign': {
          const parts = /^(\S+)\s+(\S+)$/.exec(arg)
          if (!parts) return 'Use “assign <id> <bot>”.'
          return await dispatch({
            type: 'task.assign',
            id: task(parts[1]!).id,
            botId: botId(parts[2]!),
          })
        }
        case 'work':
          return await dispatch({ type: 'task.run', id: task(arg).id })
        case 'stop':
          return await dispatch({ type: 'task.stop', id: task(arg).id })
        case 'report':
          return taskReport(task(arg))
        case 'tasks': {
          const names = new Map(agent.store.list('bot').map((b) => [b.id, b.name]))
          const items = tasks()
          const graph = taskGraph(items)
          return listing(items, 'No tasks.', (task, id) =>
            [
              task.done ? '✓' : '○',
              id,
              task.title,
              '·',
              names.get(task.botId ?? 'piteser') ?? task.botName ?? 'Removed bot',
              '·',
              task.done ? 'done' : graph.blocked(task) ? 'blocked' : (task.work?.status ?? 'open'),
            ].join(' '),
          )
        }
        case 'task':
          return await dispatch({ type: 'task.create', title: arg })
        case 'done':
          return await dispatch({
            type: 'task.set',
            id: resolveId(tasks(), arg),
            done: true,
          })
        case 'memories': {
          const query = arg.toLowerCase()
          return listing(
            agent.scope.visibleMemories(),
            query ? 'No matching memories.' : 'No saved memories.',
            (memory, id) =>
              memory.text.toLowerCase().includes(query) ? id + ' ' + memory.text : undefined,
          )
        }
        case 'remember':
          return await dispatch({ type: 'memory.save', text: arg })
        case 'forget':
          return await dispatch({
            type: 'memory.forget',
            id: resolveId(agent.scope.visibleMemories(), arg),
          })
        case 'github':
        case 'notion':
        case 'gmail':
          return await dispatch({ type: 'lookup.request', service: verb, query: arg })
        case 'approvals':
          return listing(approvals(), 'No pending approvals.', (request, id) =>
            request.status === 'pending' ? id + ' ' + describeAction(request.action) : undefined,
          )
        case 'approve':
        case 'deny':
          return await dispatch({
            type: 'approval.decide',
            id: resolveId(approvals(), arg),
            approve: verb === 'approve',
          })
        default: {
          // Ordinary Slack owner DMs go to the coordinator. Unknown commands
          // and other transports never fall through into a model request.
          if (source !== 'slack' || /^\s*[/!]/.test(text)) return null
          const bot = agent.store.read('bot', 'piteser')!
          return await chat(text, bot.provider, bot.model)
        }
      }
    } catch (error) {
      if (signal?.aborted || agent.scope.commandAccounts[source] !== key) return null
      if (error instanceof AgentError) return error.message
      if (error instanceof ZodError) return 'Missing or invalid input. Send “help” for commands.'
      throw error
    }
  }
  handle.bindAccount = (source, account) => {
    agent.scope.bindDirectAccount(source, accountKey(JSON.stringify(account)), 'adapter')
  }
  return handle
}

// Leave enough room for the truncation notice on both transports.
export function replyText(text: string) {
  return text.length <= 4000 ? text : text.slice(0, 3900).toWellFormed() + '\n' + more
}
