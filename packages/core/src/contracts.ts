import { z } from 'zod'
import type { DiscussionSummary } from './board.ts'

export const id = z.string().regex(/^[A-Za-z0-9_:.~-]{1,160}$/)
const text = (limit: number) => z.string().trim().min(1).max(limit)
export const provider = z.enum(['cod', 'codeo', 'claude'])
export const modelId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/[\]-]{0,159}$/)
export const service = z.enum(['github', 'notion', 'gmail'])
export const model = z.object({ provider, model: modelId })
export type Model = z.infer<typeof model>
export type Provider = Model['provider']
export type Service = z.infer<typeof service>
const source = z.enum(['web', 'slack', 'telegram'])
export type Source = z.infer<typeof source>

export const task = z.object({ id, title: text(300), done: z.boolean(), createdAt: z.number() })
export const memory = z.object({ id, text: text(2000), createdAt: z.number() })
export const action = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('search'), service, query: text(300) }).strict(),
  z.object({ kind: z.literal('task'), title: text(300) }).strict(),
  z.object({ kind: z.literal('memory'), text: text(2000) }).strict(),
])
export const resultItem = z.object({
  title: z.string(),
  url: z.url().optional(),
  detail: z.string().optional(),
})
export const approval = z.object({
  id,
  action,
  createdAt: z.number(),
  source,
  threadId: id.optional(),
  status: z.enum(['pending', 'running', 'completed', 'denied', 'failed']),
  results: z.array(resultItem).optional(),
  error: z.string().optional(),
})
export const turn = model.extend({
  id,
  prompt: text(16000),
  reply: z.string(),
  createdAt: z.number(),
  status: z.enum(['running', 'completed', 'failed', 'cancelled']),
  approvalId: id.optional(),
})
export const threadSummary = z.object({
  id,
  title: z.string(),
  pinned: z.boolean().optional(),
  preview: z.string().max(120).optional(),
  source,
  updatedAt: z.number(),
  running: z.boolean(),
})
export const thread = threadSummary.extend({ turns: z.array(turn) })
export type Task = z.infer<typeof task>
export type Memory = z.infer<typeof memory>
export type Approval = z.infer<typeof approval>
export type Action = z.infer<typeof action>
export type ResultItem = z.infer<typeof resultItem>
export type Turn = z.infer<typeof turn>
export type Thread = z.infer<typeof thread>
export type ThreadSummary = z.infer<typeof threadSummary>

export const agentCommand = z.discriminatedUnion('type', [
  z.object({ type: z.literal('task.create'), title: task.shape.title }),
  z.object({ type: z.literal('task.set'), id, done: z.boolean() }),
  z.object({ type: z.literal('task.delete'), id }),
  z.object({ type: z.literal('memory.save'), text: memory.shape.text }),
  z.object({ type: z.literal('memory.forget'), id }),
  z.object({ type: z.literal('lookup.request'), service, query: text(300) }),
  z.object({ type: z.literal('approval.decide'), id, approve: z.boolean() }),
  z.object({ type: z.literal('thread.rename'), id, title: text(80) }),
  z.object({ type: z.literal('thread.pin'), id, pinned: z.boolean() }),
  z.object({ type: z.literal('thread.delete'), id }),
  z.object({ type: z.literal('run.cancel'), id }),
])
export const ask = model.extend({ runId: id, threadId: id, prompt: turn.shape.prompt })
export type Ask = z.infer<typeof ask>
export type ProviderInfo = {
  id: Provider
  label: string
  available: boolean
  models: string[]
  defaultModel: string
}
export type Connection = { id: Service; available: boolean; description: string }
export type MessagingChannels = { slack: boolean; telegram: boolean }
export type Workspace = MessagingChannels & {
  revision: number
  tasks: Task[]
  memories: Memory[]
  approvals: Approval[]
  threads: ThreadSummary[]
  discussions: DiscussionSummary[]
  providers: ProviderInfo[]
  connections: Connection[]
}
export type ChatContext = {
  discussion?: { name: string; role: string }
  capabilities?: MessagingChannels & { search: Service[] }
  threadId: string
  runId: string
  selection: Model
  history: Pick<Turn, 'prompt' | 'reply'>[]
  memories: string[]
  tasks: string[]
  prompt: string
}

export function describeAction(value: Action) {
  switch (value.kind) {
    case 'task':
      return `Add task “${value.title}”`
    case 'memory':
      return `Remember “${value.text}”`
    case 'search':
      return `Search ${{ github: 'GitHub', notion: 'Notion', gmail: 'Gmail' }[value.service]} for “${value.query}”`
  }
}
