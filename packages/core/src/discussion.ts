import { z } from 'zod'
import { workAgentId } from './participation.ts'

const id = z.int().positive()
const timestamp = z.int().nonnegative()
export const discussionKind = z.enum([
  'note',
  'question',
  'proposal',
  'dependency',
  'blocker',
  'commitment',
  'disagreement',
])
const post = {
  kind: discussionKind,
  text: z.string().trim().min(1).max(2000),
  replyTo: id.nullable(),
  mentions: z
    .array(workAgentId)
    .max(workAgentId.options.length)
    .refine((ids) => new Set(ids).size === ids.length),
}
const target = { commandId: z.uuid(), id, version: id }
export const discussionCommand = z.discriminatedUnion('action', [
  z.strictObject({ ...target, action: z.literal('post'), ...post }),
  z.strictObject({ ...target, action: z.literal('discuss') }),
  z.strictObject({ ...target, action: z.enum(['resolve', 'reopen']), messageId: id }),
])
export type DiscussionCommand = z.infer<typeof discussionCommand>

// A model can contribute as itself or stay silent. Only a person can resolve
// an issue, reopen it or ask the team for another round.
export const discussionResponse = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('silent') }),
  z.strictObject({ action: z.literal('post'), ...post }),
])
export type DiscussionResponse = z.infer<typeof discussionResponse>

export const discussionMessage = z.object({
  id,
  workId: id,
  workVersion: id,
  at: timestamp,
  agentId: workAgentId.nullable(),
  model: z.string().nullable(),
  ...post,
  resolvedAt: timestamp.nullable(),
})
export type DiscussionMessage = z.infer<typeof discussionMessage>

export const discussionState = z.object({
  messages: z.array(discussionMessage),
  pending: z.int().nonnegative(),
  failed: z.int().nonnegative(),
  allSilent: z.boolean(),
  enabled: z.boolean(),
})
export type DiscussionState = z.infer<typeof discussionState>
