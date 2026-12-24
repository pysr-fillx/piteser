import { randomUUID } from 'node:crypto'
import {
  action,
  proposal,
  describeAction,
  type Action,
  type Approval,
  type Source,
} from '@piteser/core'
import type { Connectors } from './connectors.ts'
import { AgentError, type DomainEvent, type Store } from './store.ts'

export function propose(value: Action, source: Source, threadId?: string): Approval {
  return {
    id: randomUUID(),
    createdAt: Date.now(),
    source,
    threadId,
    action: action.parse(value),
    status: 'pending',
  }
}

// A model can suggest one structured action. Neither text nor streamed tokens
// are executable. Only a later owner command can accept this stored proposal.
export function parseProposal(output: string) {
  if (!output.trimStart().startsWith('{')) return
  try {
    const value: unknown = JSON.parse(output)
    if (
      !value ||
      typeof value !== 'object' ||
      Object.keys(value).length !== 1 ||
      !('piteser' in value)
    )
      return
    const parsed = proposal.safeParse(value.piteser)
    if (parsed.success) return parsed.data
  } catch {
    /* Normal prose, including JSON examples, remains a message. */
  }
}

export async function decide(
  store: Store,
  services: Connectors,
  requestId: string,
  id: string,
  accept: boolean,
  signal: AbortSignal,
  delegate: (record: Approval) => string | Promise<string>,
) {
  const record = store.read('approval', id)
  if (!record || record.status !== 'pending')
    throw new AgentError('This request is no longer pending.', 409)
  if (!accept) {
    store.commit(requestId, { type: 'approval.denied', approval: { ...record, status: 'denied' } })
    return 'Request denied.'
  }
  const value = record.action
  if (value.kind === 'delegate') return delegate(record)
  const accepted: DomainEvent = {
    type: 'approval.accepted',
    approval: { ...record, status: 'running' },
  }
  const completed: Approval = { ...record, status: 'completed' }
  if (value.kind !== 'search') {
    const created = { id: randomUUID(), createdAt: Date.now() }
    const change: DomainEvent =
      value.kind === 'task'
        ? {
            type: 'task.created',
            task: {
              ...created,
              title: value.title,
              done: false,
              botId: 'piteser',
              botName: 'Piteser',
            },
          }
        : { type: 'memory.saved', memory: { ...created, text: value.text } }
    store.commit(requestId, accepted, change, { type: 'action.completed', approval: completed })
    return 'Approved. ' + describeAction(value)
  }
  // Persist the claim before awaiting external I/O, so two clients cannot
  // approve the same request and a restart never silently retries it.
  store.commit(requestId, accepted)
  try {
    completed.results = await services.lookup(value.service, value.query, signal)
  } catch {
    const error = 'Search failed. Check the connection and submit a new request.'
    store.commit(null, { type: 'action.failed', approval: { ...record, status: 'failed', error } })
    return error
  }
  store.commit(null, { type: 'action.completed', approval: completed })
  return (
    completed.results
      .map((result) => [result.title, result.detail, result.url].filter(Boolean).join(' · '))
      .join('\n') || 'No results found.'
  )
}
