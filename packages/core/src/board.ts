import { z } from 'zod'
import { patchNote, patchNoteCommands, patchFeedback } from './patch-notes.ts'
import { projectCheck } from './board-evidence.ts'
import { attachmentIds, attachments } from './attachments.ts'
import { bot, id, model } from './contracts.ts'
import { projectKey, teamProject } from './projects.ts'
import { slackVerification } from './slack-verification.ts'
import { scheduleOccurrence } from './workflows.ts'

const text = (limit: number) => z.string().trim().min(1).max(limit)
const title = text(200)
const body = z.string().trim().max(12000)
const commentBody = z.string().trim().max(8000)
const takeawayLimit = 120

// One line on the Board, with the original reply available on demand. Older
// reports often start with a role heading followed by a bold decision.
export function boardTakeaway(body: string) {
  let fence = ''
  for (const raw of body.split('\n')) {
    const line = raw.trim()
    const marker = line.match(/^(`{3,}|~{3,})/)?.[0]
    if (marker && (!fence || marker.startsWith(fence))) {
      fence = fence ? '' : marker
      continue
    }
    if (fence || /^(?:[|>]|#{1,6}\s+(?!(?:decision|status|verdict)\s*[:—–-]))/i.test(line)) continue
    const plain = line
      .replace(/^(?:#{1,6}|[-*+]|\d+[.)])\s+/, '')
      .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1')
      .replace(/\*\*|__|`/g, '')
      .replace(/^(?:decision|status|verdict|summary|recommendation)\s*[:—–-]\s*/i, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(plain)) continue
    const first = plain.match(/^.*?(?:[.!?](?=\s|$)|[。！？])/u)?.[0] ?? plain
    if (first.length <= takeawayLimit) return first
    let excerpt = ''
    for (const { segment, index } of new Intl.Segmenter(undefined, {
      granularity: 'grapheme',
    }).segment(first)) {
      if (index + segment.length >= takeawayLimit) break
      excerpt += segment
    }
    if (!/\s/.test(first.charAt(excerpt.length))) excerpt = excerpt.replace(/\s+\S*$/, '')
    return excerpt.trimEnd() + '…'
  }
  return 'View reply'
}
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
// Snapshot shown at approval. The host compares the full selection against
// server settings before sharing any source with an engineer.
export const patchWorkspace = z.strictObject({
  repo: z
    .string()
    .max(160)
    .regex(/^[\w-]+\/[\w.-]+$/),
  sha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  root: z
    .string()
    .max(160)
    .regex(/^(?:[\w-][\w.-]*(?:\/[\w-][\w.-]*)*)?$/),
  files: z
    .array(
      z
        .string()
        .max(200)
        .regex(/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.(?:[cm]?[jt]s|jsonc?)$/),
    )
    .min(2)
    .max(32),
})
export type PatchWorkspace = z.infer<typeof patchWorkspace>
const patchResult = z.object({
  status: z.enum(['passed', 'failed', 'unavailable']),
  passed: z.int().nonnegative().optional(),
  failed: z.int().nonnegative().optional(),
})
const patchCheck = patchWorkspace.pick({ repo: true, sha: true }).extend({
  baseline: patchResult,
  draft: patchResult,
  reduced: z.boolean(),
  attempt: z.int().positive(),
})
const delegation = z.object({
  specialists: z
    .array(bot)
    .min(1)
    .max(3)
    .refine((team) => new Set(team.map((member) => member.id)).size === team.length),
  coordinator: bot,
  workspace: patchWorkspace.optional(),
})

// A missing author means the owner. Persist a snapshot of the participant
// so that a later change in providers or personas cannot reattribute a reply.
export const boardComment = z
  .object({
    id,
    parentId: id.optional(),
    body: commentBody,
    takeaway: text(takeawayLimit).optional(),
    patch: z.string().min(1).max(64000).optional(),
    patchCheck: patchCheck.optional(),
    patchSource: patchWorkspace
      .pick({ repo: true, sha: true })
      .extend({
        engineer: id,
        baseline: patchResult.optional(),
      })
      .optional(),
    patchNotes: z.array(patchNote).max(100).optional(),
    projectChecks: z.array(projectCheck).max(2).optional(),
    projectRead: z.enum(['skipped', 'unreported', 'checked']).optional(),
    handoff: text(1200).optional(),
    attachments: attachments.optional(),
    createdAt: z.number(),
    vote,
    author: participant.optional(),
    runId: id.optional(),
    boardRole: z.enum(['specialist', 'coordinator']).optional(),
    slackVerification: slackVerification.optional(),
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
  project: projectKey.optional(),
  // A paired project view can jump to the proof without loading the post.
  // Sender, destination and permalink stay in the full Board comment.
  lastDelivery: z
    .object({
      entryId: id,
      project: projectKey,
      date: z.iso.date(),
      checkedAt: z.number(),
    })
    .optional(),
  assignment: z
    .object({
      id,
      project: projectKey.optional(),
      historical: z.literal(true).optional(),
      completed: progress.optional(),
      total: progress.optional(),
      status: discussionRun.shape.status,
      updatedAt: z.number(),
    })
    .optional(),
  workflowId: id.optional(),
  workflowVersion: id.optional(),
  // Older assignments recorded only a rule ID, mode and optional event.
  scheduleOrigin: scheduleOccurrence
    .partial({ version: true, at: true, sequence: true, reason: true })
    .extend({ automatic: z.boolean() })
    .optional(),
  fromSlack: z.literal(true).optional(),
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
  ...patchNoteCommands,
  z
    .object({
      type: z.literal('discussion.create'),
      project: projectKey.optional(),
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
    feedback: patchFeedback.optional(),
    id,
    ...delegation.shape,
    ownerCommentId: id.optional(),
    create: z.strictObject({ title, body: text(12000), project: projectKey.optional() }).optional(),
    reviewedBrief: z.strictObject({ title, body: text(12000) }).optional(),
  }),
  z.object({ type: z.literal('discussion.stop'), id }),
  z.object({ type: z.literal('discussion.delete'), id }),
])

export type Vote = z.infer<typeof vote>
export type Participant = z.infer<typeof participant>
export type BoardComment = z.infer<typeof boardComment>
export type DiscussionRun = z.infer<typeof discussionRun>
export type DiscussionSummary = z.infer<typeof discussionSummary>

// A comment invitation replaces the current discussion run. Keep the last
// delegation's identity for its own review and look up reports by that ID.
// No roles, model prompts or error content are copied into the summary.
export function latestAssignment(post: Discussion): DiscussionSummary['assignment'] {
  const { run, assignment } = post
  if (!run?.delegation) return assignment
  if (
    assignment?.id === run.id &&
    assignment.status === run.status &&
    assignment.completed === run.completed &&
    assignment.total === run.total
  )
    return assignment
  return {
    id: run.id,
    status: run.status,
    // Completed delegations in pre-upgrade records have no assignment.
    // Preserve that distinction even after a later vote or guest reply.
    ...(!assignment && run.status === 'completed' ? { historical: true as const } : {}),
    completed: run.completed,
    total: run.total,
    updatedAt: post.updatedAt,
    project: post.project ?? teamProject(run.delegation.specialists.map((bot) => bot.id)),
  }
}
export type Discussion = z.infer<typeof discussion>
export type DiscussionCommand = z.infer<typeof discussionCommand>
