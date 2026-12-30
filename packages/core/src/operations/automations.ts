import { z } from 'zod'
import { id } from '../contracts.ts'
import { releaseProject } from '../releases.ts'
import { workItem, workRef } from './work.ts'
import { discussionRun } from '../board.ts'
import { slackRequest, slackResearch, slackRule } from '../mentions.ts'
import { schedule } from '../schedules.ts'
import { slackVerification, slackVerificationTarget } from '../slack-verification.ts'
import { workflow } from '../workflows.ts'

export const automationFocus = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('workflow'), id }),
  z.strictObject({ kind: z.literal('schedule'), id }),
  z.strictObject({ kind: z.literal('slack') }),
  z.strictObject({ kind: z.literal('release'), id: releaseProject }),
])
const count = z.int().nonnegative()
export const automationPageSize = 12
export const automationsQuery = z.strictObject({
  focus: automationFocus.optional(),
  offset: count.optional(),
})

// A check may start private work or prepare a draft for review.
// Keep the check receipt and the assignment outcome separate.
const draft = z.strictObject({
  work: workRef,
  ready: z.boolean(),
  expiresAt: count,
  scheduleId: id.optional(),
})
const definition = workflow.pick({ id: true, version: true, title: true, project: true }).extend({
  kind: z.enum(['research', 'delivery']),
  eligible: z.boolean(),
  pending: draft.optional(),
})
const rule = schedule.omit({ history: true, privateRunKey: true }).extend({
  automatic: z.boolean(),
  overdueMs: count,
  last: schedule.shape.history.element.shape.outcome.optional(),
})
const outcome = z.strictObject({
  id,
  workflowVersion: id.optional(),
  createdAt: count,
  assignment: discussionRun.shape.status.optional(),
  delivery: z
    .strictObject({
      date: slackVerificationTarget.shape.date,
      status: z.union([
        slackVerification.options[0].shape.status,
        slackVerification.options[1].shape.status,
      ]),
    })
    .optional(),
})
const receipt = schedule.shape.history.element.omit({ questionId: true }).extend({
  entry: id,
  triggeredBy: workRef.optional(),
  pending: draft.optional(),
  work: outcome.optional(),
})
const goal = workflow.pick({ finish: true, inputs: true }).extend({
  reports: z
    .array(
      slackVerificationTarget.pick({
        title: true,
        channel: true,
        period: true,
        offsetMinutes: true,
      }),
    )
    .max(32)
    .optional(),
  team: z
    .array(
      z.strictObject({
        id,
        name: z.string().max(100),
        eligible: z.boolean(),
      }),
    )
    .max(3),
})
const slack = z.strictObject({
  ownerMessages: z.boolean(),
  mentions: z.boolean(),
  delegates: z.boolean(),
  classifies: z.boolean(),
  research: z.boolean(),
  replies: z.boolean(),
  agentReplies: z.boolean(),
  fixedRules: count,
  monitor: z
    .strictObject({
      enabled: z.boolean(),
      channels: count,
      checkedAt: count.optional(),
      error: z.string().max(240).optional(),
    })
    .optional(),
})
const mention = slackRequest
  .pick({
    id: true,
    createdAt: true,
    channelId: true,
    channelLabel: true,
    automatic: true,
    status: true,
    intent: true,
    deciding: true,
    observed: true,
    recovered: true,
  })
  .extend({
    delegated: z.boolean(),
    queued: z.boolean(),
    assessment: slackRequest.shape.assessment
      .unwrap()
      .pick({ observation: true, at: true })
      .optional(),
    research: slackResearch.shape.status.optional(),
  })

const detail = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('release'),
    id: releaseProject,
    total: count,
    work: z
      .array(
        workItem
          .pick({ id: true, title: true, updatedAt: true, detail: true, status: true })
          .strict(),
      )
      .max(automationPageSize),
  }),
  z.strictObject({
    kind: z.literal('workflow'),
    id,
    goal,
    total: count,
    work: z.array(outcome).max(automationPageSize),
  }),
  z.strictObject({
    kind: z.literal('schedule'),
    id,
    goal: goal.optional(),
    checks: z.array(receipt).max(12),
  }),
  z.strictObject({
    kind: z.literal('slack'),
    total: count,
    rules: z.array(
      slackRule.pick({
        sender: true,
        senderId: true,
        senderLabel: true,
        channelId: true,
        channelLabel: true,
        createdAt: true,
      }),
    ),
    requests: z.array(mention).max(automationPageSize),
  }),
])
export const automationsResult = z.strictObject({
  revision: count,
  releases: z.array(releaseProject),
  schedules: z.array(rule),
  workflows: z.array(definition),
  slack,
  selected: detail.nullable(),
})

export type AutomationFocus = z.infer<typeof automationFocus>
export type AutomationsQuery = z.infer<typeof automationsQuery>
export type AutomationsResult = z.infer<typeof automationsResult>
export type AutomationDetail = z.infer<typeof detail>
export type AutomationGoal = z.infer<typeof goal>
export type WorkflowOutcome = z.infer<typeof outcome>
export type ScheduleRule = z.infer<typeof rule>
