import { z } from 'zod'
import { intakeRef as reference, workItem, workRef } from './work.ts'
import { bot, id, model, promptLimit } from '../contracts.ts'
import { slackRequest } from '../mentions.ts'
import { checkSequence, schedule, type Schedule } from '../schedules.ts'

export function scheduleEntry(history: Schedule['history'], index: number): string {
  const sequence = checkSequence(history, index)
  // Preserve existing two-digit links and the feed's lexical cursor order.
  const suffix =
    sequence < 100 ? String(sequence).padStart(2, '0') : 'x' + String(sequence).padStart(16, '0')
  return history[index]!.at + '.' + suffix
}

export const intakeSources = ['slack', 'telegram', 'web', 'schedule'] as const
export type IntakeSource = (typeof intakeSources)[number]
const source = z.enum(intakeSources)
const role = z.enum(['root', 'reply', 'dm', 'command', 'chat', 'check'])
export type IntakeRef = z.infer<typeof reference>
const cursor = z.strictObject({ at: z.number(), ref: reference })
export type IntakeCursor = z.infer<typeof cursor>

// A feed query is deliberately separate from inspecting a single source.
// No caller-supplied workspace, channel, or raw provider query is accepted.
export const intakeQuery = z.union([
  z.strictObject({
    source: source.optional(),
    role: role.optional(),
    search: z.string().trim().max(120).optional(),
    after: cursor.optional(),
  }),
  z.strictObject({ focus: reference }),
])
export type IntakeQuery = z.infer<typeof intakeQuery>

const arrival = cursor.extend({
  source,
  role,
  postedAt: z.number().optional(),
  location: z.string().max(240),
  sender: z.string().max(100),
  preview: z.string().max(180),
  status: z.string().max(32),
})
export type Arrival = z.infer<typeof arrival>

// Allowlist the original fields for a paired owner. Never serialize the
// transport, follow-up research, files, workspace permissions, or secrets.
const slackOrigin = slackRequest
  .pick({
    teamId: true,
    appId: true,
    channelId: true,
    threadTs: true,
    messageTs: true,
    senderId: true,
    sender: true,
    observed: true,
    recovered: true,
    text: true,
  })
  .extend({
    kind: z.literal('slack'),
    eventId: id.optional(),
    originalText: z.string().max(40000).optional(),
  })
const chatOrigin = z.strictObject({
  kind: z.literal('thread'),
  threadId: id,
  turnId: id,
  prompt: z.string().max(promptLimit),
  attachmentCount: z.int().nonnegative(),
  ...model.shape,
})
const commandOrigin = z.strictObject({
  kind: z.literal('command'),
  threadId: id,
  requestId: id,
  command: z.enum(['task', 'delegate']),
  botId: id.optional(),
  botName: bot.shape.name.optional(),
})
const scheduleOrigin = schedule.shape.history.element.extend({
  kind: z.literal('schedule'),
  scheduleId: id,
  workflowId: id,
})

// Only a retained, admitted receipt can become an Intake link. A private
// history observation has neither a local ID nor any public excerpt.
const contextSource = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('receipt'),
    ref: z.strictObject({ kind: z.literal('slack'), id }),
    role: z.enum(['root', 'reply']),
    position: z.int().positive(),
    at: z.number(),
  }),
  z.strictObject({ kind: z.literal('history') }),
  z.strictObject({ kind: z.literal('unavailable') }),
])
export type ContextSource = z.infer<typeof contextSource>
const routing = z.discriminatedUnion('decision', [
  z.strictObject({ decision: z.literal('unknown') }),
  slackRequest.shape.routing
    .unwrap()
    .pick({ decision: true, reason: true, project: true, projectSource: true })
    .extend({
      context: z.array(contextSource).max(32),
      workUnavailable: z.literal(true).optional(),
    }),
])
export type IntakeRouting = z.infer<typeof routing>

export const intakePageSize = 25
export const contextSize = 9
const intakeDetail = z.strictObject({
  item: arrival,
  origin: z.discriminatedUnion('kind', [slackOrigin, chatOrigin, commandOrigin, scheduleOrigin]),
  message: z.string(),
  response: z.string().max(6000).optional(),
  reason: z.string().max(600).optional(),
  work: workRef.optional(),
  triggeredBy: workRef.optional(),
  assignment: workItem.pick({ status: true, agents: true, delivery: true }).optional(),
  routing: routing.optional(),
  context: z.strictObject({
    total: z.int().positive(),
    start: z.int().nonnegative(),
    root: reference.optional(),
    previous: reference.optional(),
    next: reference.optional(),
    entries: z
      .array(
        arrival.extend({
          response: z.string().max(180).optional(),
          relation: z.enum(['start', 'continued', 'other']).optional(),
        }),
      )
      .max(contextSize),
  }),
})
export type IntakeDetail = z.infer<typeof intakeDetail>

export const intakeResult = z.discriminatedUnion('view', [
  z.strictObject({
    view: z.literal('feed'),
    counts: z.record(source, z.int().nonnegative()),
    entries: z.array(arrival).max(intakePageSize),
    next: cursor.optional(),
  }),
  z.strictObject({ view: z.literal('source'), detail: intakeDetail.nullable() }),
])
export type IntakeResult = z.infer<typeof intakeResult>
