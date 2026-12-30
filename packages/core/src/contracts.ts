import { z } from 'zod'
import {
  attachmentIds,
  attachments,
  type AttachmentContent,
  type AttachmentType,
} from './attachments.ts'
import type { DiscussionSummary, PatchWorkspace } from './board.ts'
import { projectKey, projectUpdate, projectVersion, type ProjectProfile } from './projects.ts'
import type { Question, Workflow } from './workflows.ts'
import type { Schedule } from './schedules.ts'
import type { ResultMark } from './continuity.ts'
import type { FollowUp } from './follow-up.ts'
import type { SlackRequest, SlackRule } from './mentions.ts'
import type { InboxRecord } from './inbox.ts'
import type { SlackVerification } from './slack-verification.ts'

export const id = z.string().regex(/^[A-Za-z0-9_:.~-]{1,160}$/)
// Chats, specialist tasks and Board runs share this host-wide limit.
export const runLimit = 4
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

// A name doubles as a one-word handle in owner DMs. The permanent ID binds
// rooms and assignments even when the owner changes the display name.
const botFields = model.extend({
  name: text(32).regex(/^[\p{L}][\p{L}\p{M}\p{N}_-]*$/u),
  role: text(600),
})
export const bot = botFields.extend({ id, coordinator: z.boolean() })
export type Bot = z.infer<typeof bot>
export const taskWork = z.object({
  id,
  status: z.enum(['running', 'stopping', 'completed', 'failed', 'cancelled']),
  bot,
  startedAt: z.number(),
  finishedAt: z.number().optional(),
  report: text(8000).optional(),
  error: z.string().optional(),
  approvalId: id.optional(),
})
export type TaskWork = z.infer<typeof taskWork>
const dependencyIds = z
  .array(id)
  .max(32)
  .refine((ids) => new Set(ids).size === ids.length)
const dependencyVersion = z.union([z.literal('initial'), z.uuid()])
export const task = z.object({
  id,
  dependsOn: dependencyIds.optional(),
  // A workspace projection can withhold a private prerequisite's identity.
  unavailableDependencyCount: z.int().positive().max(32).optional(),
  dependencyVersion: z.uuid().optional(),
  project: projectKey.optional(),
  title: text(300),
  done: z.boolean(),
  createdAt: z.number(),
  botId: id.optional(),
  botName: bot.shape.name.optional(),
  work: taskWork.optional(),
  workHistory: z.array(taskWork).max(3).optional(),
})
// Only the server attaches provenance. A saved or edited note belongs to the
// owner and must never be overwritten by a later automatic correction.
export const memory = z.object({
  id,
  text: text(2000),
  createdAt: z.number(),
  learned: z
    .object({
      source,
      threadId: id,
      turnId: id,
      startRevision: z.int().positive(),
      key: text(200).optional(),
    })
    .optional(),
})
export type MemoryHistoryPreview = {
  revision: number
  checked: number
  candidates: { id: string; text: string; source: Source; createdAt: number }[]
  more: boolean
}
export type MemoryConflict = {
  id: string
  revision: number
  source: Source
  proposed: string
  createdAt: number
}
const personalActions = [
  z.object({ kind: z.literal('search'), service, query: text(300) }).strict(),
  z.object({ kind: z.literal('task'), title: text(300) }).strict(),
  z.object({ kind: z.literal('memory'), text: text(2000) }).strict(),
] as const
// A model can name a specialist by ID. Only the server can attach a trusted
// snapshot of the actual recipient, instructions and provider for review.
const boardBrief = z.strictObject({
  title: text(200),
  body: text(3000),
  specialistIds: z
    .array(id)
    .min(1)
    .max(3)
    .refine((ids) => new Set(ids).size === ids.length),
})
export const proposal = z.discriminatedUnion('kind', [
  ...personalActions,
  z.object({ kind: z.literal('delegate'), title: task.shape.title, botId: id }).strict(),
  boardBrief.extend({ kind: z.literal('board') }),
  boardBrief.extend({
    kind: z.literal('clarify'),
    question: text(160).regex(/^[^\r\n]+$/),
    finish: text(800),
  }),
])
export const action = z.discriminatedUnion('kind', [
  ...personalActions,
  z.object({ kind: z.literal('delegate'), title: task.shape.title, bot }).strict(),
])
export const resultItem = z.object({
  title: z.string(),
  url: z.url().optional(),
  detail: z.string().optional(),
})
export const approval = z.object({
  id,
  project: projectKey.optional(),
  action,
  decidedAt: z.number().optional(),
  decidedVia: source.optional(),
  finishedAt: z.number().optional(),
  createdAt: z.number(),
  source,
  threadId: id.optional(),
  taskId: id.optional(),
  status: z.enum(['pending', 'running', 'completed', 'denied', 'failed']),
  results: z.array(resultItem).optional(),
  error: z.string().optional(),
})
export const promptLimit = 16000
export const turn = model
  .extend({
    id,
    prompt: z.string().trim().max(promptLimit),
    attachments: attachments.optional(),
    reply: z.string(),
    createdAt: z.number(),
    status: z.enum(['running', 'completed', 'failed', 'cancelled']),
    approvalId: id.optional(),
    boardDraft: boardBrief.extend({ id, project: projectKey.optional() }).optional(),
    questionId: id.optional(),
    learnedMemoryIds: z.array(id).optional(),
    // The server can exclude a turn permanently, including during a pause.
    // Older messages lack this field and require a matching journal receipt.
    memoryReviewable: z.boolean().optional(),
    botName: bot.shape.name.optional(),
  })
  .refine((value) => value.prompt || value.attachments, 'Write a message or attach a file.')
const threadFields = z.object({
  id,
  project: projectKey.optional(),
  title: z.string(),
  pinned: z.boolean().optional(),
  preview: z.string().max(120).optional(),
  source,
  botId: id.optional(),
  botName: bot.shape.name.optional(),
  updatedAt: z.number(),
  running: z.boolean(),
})
// Derived on read for channel activity. Never persist a second copy of a prompt.
export const threadSummary = threadFields.extend({ latestPrompt: z.string().max(120).optional() })
export const thread = threadFields.extend({ turns: z.array(turn) })
export type Task = z.infer<typeof task>
export type Memory = z.infer<typeof memory>
export type Approval = z.infer<typeof approval>
export type Action = z.infer<typeof action>
export type ResultItem = z.infer<typeof resultItem>
export type Turn = z.infer<typeof turn>
export type Thread = z.infer<typeof thread>
export type ThreadSummary = z.infer<typeof threadSummary>

export const teamCommand = z.discriminatedUnion('type', [
  botFields.extend({ type: z.literal('bot.create') }),
  botFields.extend({ type: z.literal('bot.update'), id }),
  z.object({ type: z.literal('bot.delete'), id }),
  z.object({
    type: z.literal('task.create'),
    title: task.shape.title,
    botId: id.optional(),
    project: projectKey.optional(),
    dependsOn: dependencyIds.optional(),
  }),
  z.strictObject({
    type: z.literal('task.dependencies'),
    id,
    dependsOn: dependencyIds,
    expectedDependencies: dependencyVersion,
  }),
  z.object({
    type: z.literal('task.assign'),
    id,
    botId: id,
    expectedDependencies: dependencyVersion.optional(),
  }),
  z.object({
    type: z.literal('task.delegate'),
    dependsOn: z.never().optional(),
    project: projectKey.optional(),
    title: task.shape.title,
    botId: id,
    expectedBot: bot.optional(),
  }),
  z.object({
    type: z.literal('task.run'),
    id,
    expectedBot: bot.optional(),
    expectedDependencies: dependencyVersion.optional(),
  }),
  z.object({ type: z.literal('task.stop'), id }),
  z.object({
    type: z.literal('task.set'),
    id,
    done: z.boolean(),
    expectedDependencies: dependencyVersion.optional(),
  }),
  z.object({
    type: z.literal('task.delete'),
    id,
    expectedDependencies: dependencyVersion.optional(),
  }),
])
export type TeamCommand = z.infer<typeof teamCommand>
// The channel adapter has already scoped and hashed both identifiers.
export const directTarget = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  threadId: z.string().regex(/^[a-f0-9]{64}$/),
  source: z.enum(['slack', 'telegram']),
})
export const deliveryObservation = z.enum(['found', 'absent'])
export const deliveryAssess = directTarget.extend({
  type: z.literal('delivery.assess'),
  revision: z.int().positive(),
  observation: deliveryObservation,
})
export const memoryReviewSize = 100
const memorySelection = {
  revision: z.int().nonnegative(),
  ids: z.array(id).min(1).max(memoryReviewSize),
}
export const agentCommand = z.discriminatedUnion('type', [
  projectUpdate,
  deliveryAssess,
  ...teamCommand.options,
  z.object({ type: z.literal('memory.save'), text: memory.shape.text }),
  z.object({
    type: z.literal('memory.update'),
    id,
    expected: memory.shape.text,
    text: memory.shape.text,
  }),
  z.object({
    type: z.literal('memory.forget'),
    id,
    expected: memory.shape.text.optional(),
    learnedTurnId: id.optional(),
  }),
  z.object({ type: z.literal('memory.automatic'), enabled: z.boolean() }),
  z.strictObject({
    type: z.literal('memory.resolve'),
    id,
    revision: z.int().positive(),
    choice: z.enum(['keep', 'replace']),
  }),
  z.strictObject({ type: z.literal('memory.import'), ...memorySelection }),
  z.strictObject({ type: z.literal('memory.skip'), ...memorySelection }),
  z.object({ type: z.literal('lookup.request'), service, query: text(300) }),
  z.object({
    type: z.literal('approval.decide'),
    id,
    approve: z.boolean(),
    confirmDelegation: z.boolean().optional(),
  }),
  z.object({ type: z.literal('thread.rename'), id, title: text(80) }),
  z.object({ type: z.literal('thread.pin'), id, pinned: z.boolean() }),
  z.object({ type: z.literal('thread.delete'), id }),
  z.object({ type: z.literal('run.cancel'), id }),
])
export const ask = model
  .extend({
    project: projectKey.optional(),
    projectVersion: projectVersion.optional(),
    runId: id,
    threadId: id,
    prompt: turn.shape.prompt,
    attachmentIds: attachmentIds.optional(),
    botId: id.optional(),
  })
  .refine((value) => value.prompt || value.attachmentIds, 'Write a message or attach a file.')
export type Ask = z.infer<typeof ask>
export type ProviderInfo = {
  id: Provider
  label: string
  available: boolean
  models: string[]
  defaultModel: string
  attachmentTypes?: Record<string, AttachmentType[]>
}
export type Connection = { id: Service; available: boolean; description: string }
export type MessagingChannels = { slack: boolean; telegram: boolean }
export type Workspace = MessagingChannels & {
  projects?: ProjectProfile[]
  workflows?: Workflow[]
  schedules?: Schedule[]
  questions?: Question[]
  revision: number
  bots: Bot[]
  specialistScopes?: Record<
    string,
    {
      repos: string[]
      aws: boolean
      github?: boolean
      cup?: boolean
      privateResearch?: boolean
      workspaces?: PatchWorkspace[]
    }
  >
  tasks: Task[]
  memories: Memory[]
  automaticMemory?: boolean
  memoryHistory?: boolean
  memoryConflicts?: MemoryConflict[]
  approvals: Approval[]
  inbox?: InboxRecord[]
  threads: ThreadSummary[]
  unread?: ResultMark[]
  followUps?: FollowUp[]
  slackRequests?: SlackRequest[]
  slackRules?: SlackRule[]
  slackReplies?: boolean
  slackResearchEnabled?: boolean
  slackAutoBoard?: boolean
  slackDecisions?: boolean
  slackWorkspaceReplies?: boolean
  slackAgentReplies?: boolean
  slackWorkspaceVersion?: string
  slackMonitoring?: {
    enabled: boolean
    expected: string
    channels: number
    checkedAt?: number
    error?: string
  }
  slackVerificationEnabled?: boolean
  discussions: DiscussionSummary[]
  providers: ProviderInfo[]
  connections: Connection[]
}
export type ChatContext = {
  slackBrief?: 'readiness' | 'implement' | 'investigate'
  // Verified by the host for this Slack-originated research run only.
  slackResearch?: { model: string; owner?: string; direct?: true }
  slackAnswerCheck?: true
  recordProjectCheck?: (result: import('./board-evidence.ts').ProjectCheck) => void
  projectBrief?: { name: string; brief: string }
  slackDecision?: true
  slackFollowup?: true
  attachments?: AttachmentContent[]
  discussion?: { name: string; role: string }
  canSuggestBoard?: boolean
  canSuggestSlackCheck?: boolean
  boardRole?: 'specialist' | 'coordinator'
  slackDelivery?: Pick<SlackVerification, 'status' | 'channel' | 'title' | 'date'> & {
    postedAt?: string
    reportPeriod?: string | undefined
  }
  projectQuery?: string
  allowAws?: boolean
  maintainerAccess?: 'paired' | 'privateSlack'
  projectContext?: string
  patchRequest?: boolean
  bot?: Bot
  assignment?: { taskId: string }
  specialists?: Pick<Bot, 'id' | 'name' | 'role'>[]
  taskOwners?: { name: string; status: string }[]
  capabilities?: MessagingChannels & { search: Service[] }
  threadId: string
  runId: string
  selection: Model
  history: Pick<Turn, 'prompt' | 'reply'>[]
  memories: string[]
  learning?: boolean
  tasks: string[]
  prompt: string
}

export function describeAction(value: Action) {
  switch (value.kind) {
    case 'task':
      return `Add task “${value.title}”`
    case 'memory':
      return `Remember “${value.text}”`
    case 'delegate':
      return `Delegate “${value.title}” to ${value.bot.name} via ${value.bot.provider} · ${value.bot.model} for one reply`
    case 'search':
      return `Search ${{ github: 'GitHub', notion: 'Notion', gmail: 'Gmail' }[value.service]} for “${value.query}”`
  }
}
