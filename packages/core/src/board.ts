import { z } from 'zod'
import { attachmentIds, attachments } from './attachments.ts'
import { bot, id, model } from './contracts.ts'

const text = (limit: number) => z.string().trim().min(1).max(limit)
const title = text(200)
const body = z.string().trim().max(12000)
const commentBody = z.string().trim().max(8000)
const vote = z.literal([-1, 0, 1])
const rounds = z.literal([1, 2])
const participant = model.extend({ name: text(48), role: text(600) })
const participants = z
  .array(participant)
  .min(1)
  .max(4)
  .refine(
    (people) => new Set(people.map((person) => person.name.toLowerCase())).size === people.length,
    'Choose a different name for each participant.',
  )
const progress = z.int().min(0).max(6)
const delegation = z.object({
  specialists: z
    .array(bot)
    .min(1)
    .max(3)
    .refine((team) => new Set(team.map((member) => member.id)).size === team.length),
  coordinator: bot,
})

// A missing author means the owner. Persist a snapshot of the participant
// so that a later change in providers or personas cannot reattribute a reply.
export const boardComment = z
  .object({
    id,
    parentId: id.optional(),
    body: commentBody,
    attachments: attachments.optional(),
    createdAt: z.number(),
    vote,
    author: participant.optional(),
    runId: id.optional(),
    boardRole: z.enum(['specialist', 'coordinator']).optional(),
  })
  .refine((value) => value.body || value.attachments, 'Write a reply or attach a file.')
export const discussionRun = z.object({
  id,
  status: z.enum(['running', 'stopping', 'completed', 'cancelled', 'failed']),
  participants,
  delegation: delegation.optional(),
  rounds,
  total: progress.min(1),
  completed: progress,
  nextTurn: progress,
  parentId: id.optional(),
  error: z.string().optional(),
})
export const discussionSummary = z.object({
  id,
  title,
  preview: z.string().max(180),
  vote,
  createdAt: z.number(),
  updatedAt: z.number(),
  commentCount: z.int().nonnegative(),
  running: z.boolean(),
})
export const discussion = discussionSummary
  .extend({
    body,
    attachments: attachments.optional(),
    comments: z.array(boardComment),
    run: discussionRun.optional(),
  })
  .refine((value) => value.body || value.attachments, 'Write a post or attach a file.')
export const discussionCommand = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('discussion.create'),
      id,
      title,
      body,
      attachmentIds: attachmentIds.optional(),
    })
    .refine((value) => value.body || value.attachmentIds, 'Write a post or attach a file.'),
  z
    .object({
      type: z.literal('discussion.comment'),
      id,
      parentId: id.optional(),
      body: commentBody,
      attachmentIds: attachmentIds.optional(),
    })
    .refine((value) => value.body || value.attachmentIds, 'Write a reply or attach a file.'),
  z.object({ type: z.literal('discussion.vote'), id, commentId: id.optional(), value: vote }),
  z.object({
    type: z.literal('discussion.start'),
    id,
    parentId: id.optional(),
    participants,
    rounds: rounds.optional(),
  }),
  z.strictObject({
    type: z.literal('discussion.delegate'),
    id,
    ...delegation.shape,
    create: z.strictObject({ title, body: text(12000) }).optional(),
  }),
  z.object({ type: z.literal('discussion.stop'), id }),
  z.object({ type: z.literal('discussion.delete'), id }),
])

export type Vote = z.infer<typeof vote>
export type Participant = z.infer<typeof participant>
export type BoardComment = z.infer<typeof boardComment>
export type DiscussionRun = z.infer<typeof discussionRun>
export type DiscussionSummary = z.infer<typeof discussionSummary>
export type Discussion = z.infer<typeof discussion>
export type DiscussionCommand = z.infer<typeof discussionCommand>
