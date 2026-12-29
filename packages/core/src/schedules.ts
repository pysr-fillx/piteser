import { z } from 'zod'
import { id } from './contracts.ts'
import { projectKey } from './projects.ts'

export const scheduleEvents = {
  'task.reported': 'A task report is ready',
  'task.failed': 'A task fails',
  'discussion.completed': 'A manual Board discussion finishes',
} as const
export const scheduleZone = z
  .string()
  .min(1)
  .max(100)
  .refine((zone) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone })
      return true
    } catch {
      return false
    }
  })
export const scheduleTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
export const scheduleTrigger = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('time'),
    cadence: z.enum(['daily', 'weekdays', 'weekly']),
    weekday: z.int().min(0).max(6),
    at: scheduleTime,
    timeZone: scheduleZone,
  }),
  z.strictObject({
    kind: z.literal('event'),
    event: z.enum(['task.reported', 'task.failed', 'discussion.completed']),
  }),
])
export type ScheduleTrigger = z.infer<typeof scheduleTrigger>
const config = { workflowId: id, workflowVersion: id, trigger: scheduleTrigger }
const change = { id, expected: id }
export const scheduleCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('schedule.create'), ...config }),
  z.strictObject({ type: z.literal('schedule.edit'), ...change, ...config }),
  z.strictObject({ type: z.literal('schedule.set'), ...change, enabled: z.boolean() }),
  z.strictObject({ type: z.literal('schedule.delete'), ...change }),
  z.strictObject({ type: z.literal('schedule.prepare'), ...change }),
])
export type ScheduleCommand = z.infer<typeof scheduleCommand>

export const schedule = z.strictObject({
  id,
  version: id,
  ...config,
  title: z.string().min(1).max(200),
  project: projectKey.optional(),
  enabled: z.boolean(),
  blocked: z.boolean(),
  nextAt: z.int().optional(),
  through: z.int().nonnegative(),
  history: z
    .array(
      z.strictObject({
        at: z.int(),
        dueAt: z.int().optional(),
        reason: z.enum(['manual', 'clock', 'event', 'catchup']),
        outcome: z.enum(['prepared', 'pending', 'unavailable']),
        questionId: id.optional(),
      }),
    )
    .max(12),
})
export type Schedule = z.infer<typeof schedule>

// Compare wall-clock dates in the chosen zone, including on a host in
// another zone. A skipped DST time waits for the next eligible day. The
// earlier occurrence of a repeated time is the only one eligible that day.
export function nextScheduleAt(trigger: ScheduleTrigger, after: number) {
  if (trigger.kind === 'event') return
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone: trigger.timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
  const local = (epoch: number) => {
    const pieces = Object.fromEntries(
      format.formatToParts(epoch).map((part) => [part.type, Number(part.value)]),
    )
    return Date.UTC(pieces.year!, pieces.month! - 1, pieces.day!, pieces.hour!, pieces.minute!)
  }
  const date = new Date(local(after))
  const day = 86400000
  date.setUTCHours(Number(trigger.at.slice(0, 2)), Number(trigger.at.slice(3)), 0, 0)
  for (let i = 0; i <= 14; i++) {
    const desired = date.getTime() + i * day
    const weekday = new Date(desired).getUTCDay()
    if (trigger.cadence === 'weekly' && weekday !== trigger.weekday) continue
    if (trigger.cadence === 'weekdays' && (weekday === 0 || weekday === 6)) continue
    const times = [desired - day, desired, desired + day].map(
      (sample) => desired - (local(sample) - sample),
    )
    const first = Math.min(...times.filter((instant) => local(instant) === desired))
    if (Number.isFinite(first) && first > after) return first
  }
  throw new RangeError('Unable to find an upcoming local time.')
}
