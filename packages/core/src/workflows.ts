import { z } from 'zod'
import { bot, id } from './contracts.ts'
import { projectKey } from './projects.ts'
import { slackVerificationTarget } from './slack-verification.ts'

const text = (limit: number) => z.string().trim().min(1).max(limit)
const line = (limit: number) => text(limit).regex(/^[^\r\n]+$/)
const fields = {
  title: line(200),
  brief: text(4000),
  finish: text(800),
  inputs: z
    .array(line(160))
    .max(6)
    .refine(
      (labels) =>
        new Set(labels.map((label) => label.normalize('NFKC').toLowerCase())).size ===
        labels.length,
      'Give each input a different name.',
    ),
  specialistIds: z
    .array(id)
    .min(1)
    .max(3)
    .refine((ids) => new Set(ids).size === ids.length),
  project: projectKey.optional(),
}

// Custom workflows contain only owner-reviewed instructions and references.
// Grants, patch paths, attachments and agent snapshots are never reusable.
export const workflowDefinition = z.strictObject(fields)
export type WorkflowDefinition = z.infer<typeof workflowDefinition>
export const workflow = workflowDefinition.extend({
  id,
  version: id,
  kind: z.literal('research'),
})
const delivery = workflow.extend({
  kind: z.literal('delivery'),
  project: z.enum(['cashmine', 'fillx']),
  reports: z
    .array(
      slackVerificationTarget.pick({
        title: true,
        channel: true,
        period: true,
        offsetMinutes: true,
      }),
    )
    .min(1)
    .max(32),
})
export type Workflow = z.infer<typeof workflow> | z.infer<typeof delivery>
const answers = z.array(z.string().trim().max(600)).max(6)

// A draft can stay open longer than its originating check is displayed.
// Keep the exact rule version and receipt, never the triggering content.
export const scheduleOccurrence = z.strictObject({
  id,
  version: id,
  at: z.int(),
  sequence: z.int().nonnegative(),
  reason: z.enum(['manual', 'clock', 'event', 'catchup']),
  dueAt: z.int().optional(),
  sourceRevision: z.int().positive().optional(),
})
export type ScheduleOccurrence = z.infer<typeof scheduleOccurrence>
export const question = z.strictObject({
  id,
  version: id,
  workflow: z.discriminatedUnion('kind', [workflow, delivery]),
  threadId: id.optional(),
  scheduleId: id.optional(),
  scheduleOrigin: scheduleOccurrence.optional(),
  answers,
  createdAt: z.int(),
  expiresAt: z.int(),
})
export type Question = z.infer<typeof question>

const revision = { id, expected: id }
export const workflowTeam = z.strictObject({
  coordinator: bot,
  specialists: z.array(bot).min(1).max(3),
  repositories: z.array(z.array(z.string().max(160)).max(12)).max(3),
})
export const workflowCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('workflow.create'), definition: workflowDefinition }),
  z.strictObject({ type: z.literal('workflow.edit'), ...revision, definition: workflowDefinition }),
  z.strictObject({ type: z.literal('workflow.delete'), ...revision }),
  z.strictObject({ type: z.literal('workflow.prepare'), ...revision, answers }),
  z.strictObject({ type: z.literal('question.answer'), ...revision, answers }),
  z.strictObject({ type: z.literal('question.withdraw'), ...revision }),
  z.strictObject({
    type: z.literal('workflow.start'),
    ...revision,
    reviewedBrief: z.strictObject({ title: text(200), body: text(12000) }),
    ...workflowTeam.shape,
  }),
])
export type WorkflowCommand = z.infer<typeof workflowCommand>

export function readyForReview(item: Question) {
  return item.answers.length === item.workflow.inputs.length && item.answers.every(Boolean)
}

export function workflowBrief({ workflow: job, answers }: Question) {
  const details = job.inputs.map((label, index) => label + ' — ' + answers[index])
  return {
    title: job.title,
    body: [job.brief, details.join('\n'), 'Done when\n' + job.finish].filter(Boolean).join('\n\n'),
  }
}

export function workflowDiscussionId(questionId: string) {
  return 'workflow-' + questionId
}
