import { createHash } from 'node:crypto'
import { AgentError, type Agent } from '@piteser/agent'
import { describeAction, type Command, type Source } from '@piteser/core'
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
}>
export type ChannelHandler = (
  message: DirectMessage,
  signal?: AbortSignal,
) => Promise<string | null>

const help = [
  'Ask with “ask <prompt>” (Codex) or choose “cod”, “codeo” or “claude” before your prompt.',
  'Tasks • task <title>, tasks, done <id>',
  'Memory • remember <text>, memories, forget <id>',
  'Request a search • github, notion or gmail followed by a query',
  'Review • approvals, approve <id>, deny <id>',
  'Use at least 8 characters of an ID.',
].join('\n')

// Preserve component boundaries and keep transport IDs out of persisted metadata.
function stableId(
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
  return async ({ source, account, conversation, deliveryId, text }, signal) => {
    if (
      signal?.aborted ||
      !account.length ||
      !conversation.length ||
      [...account, ...conversation, deliveryId].some((part) => !part.trim())
    )
      return null
    const requestId = stableId(source, account, deliveryId)
    if (agent.store.has(source + ':' + requestId)) return null
    const match = /^\/?([a-z]+)(?:\s+([\s\S]+))?$/i.exec(text.trim())
    const verb = match?.[1]?.toLowerCase()
    const arg = match?.[2]?.trim() ?? ''
    const dispatch = (command: Command) => agent.dispatch(requestId, command, source)

    try {
      switch (verb) {
        case 'ping':
          return 'Pong!'
        case 'help':
        case 'start':
          return help
        case 'ask':
        case 'cod':
        case 'codeo':
        case 'claude': {
          const provider = verb === 'ask' ? 'cod' : verb
          const model = agent.models.providers().find((p) => p.id === provider)
          if (!model?.available) return 'That provider is unavailable. Choose another provider.'
          const threadId = stableId(source, account, conversation)
          const turn = await agent.run(
            { runId: requestId, threadId, prompt: arg, provider, model: model.defaultModel },
            source,
            () => {},
            signal,
          )
          return turn.reply
        }
        case 'tasks':
          return listing(agent.store.list('task'), 'No tasks.', (task, id) =>
            [task.done ? '✓' : '○', id, task.title].join(' '),
          )
        case 'task':
          return await dispatch({ type: 'task.create', title: arg })
        case 'done':
          return await dispatch({
            type: 'task.set',
            id: resolveId(agent.store.list('task'), arg),
            done: true,
          })
        case 'memories':
          return listing(
            agent.store.list('memory'),
            'No saved memories.',
            (memory, id) => id + ' ' + memory.text,
          )
        case 'remember':
          return await dispatch({ type: 'memory.save', text: arg })
        case 'forget':
          return await dispatch({
            type: 'memory.forget',
            id: resolveId(agent.store.list('memory'), arg),
          })
        case 'github':
        case 'notion':
        case 'gmail':
          return await dispatch({ type: 'lookup.request', service: verb, query: arg })
        case 'approvals':
          return listing(agent.store.list('approval'), 'No pending approvals.', (request, id) =>
            request.status === 'pending' ? id + ' ' + describeAction(request.action) : undefined,
          )
        case 'approve':
        case 'deny':
          return await dispatch({
            type: 'approval.decide',
            id: resolveId(agent.store.list('approval'), arg),
            approve: verb === 'approve',
          })
        default:
          return null
      }
    } catch (error) {
      if (signal?.aborted) return null
      if (error instanceof AgentError) return error.message
      if (error instanceof ZodError) return 'Missing or invalid input. Send “help” for commands.'
      throw error
    }
  }
}

// Leave enough room for the truncation notice on both transports.
export function replyText(text: string) {
  return text.length <= 4000 ? text : text.slice(0, 3900).toWellFormed() + '\n' + more
}
