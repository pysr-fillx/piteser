import { z } from 'zod'
import { id, type Workspace } from './contracts.ts'
import { projectKey, projectMembers, projectVersion } from './projects.ts'
import { scheduleOccurrence, workflowTeam, type Workflow } from './workflows.ts'

export const scheduleEvents = {
  'task.reported': 'A task report is ready',
  'task.failed': 'A task fails',
  'discussion.completed': 'A manual Board discussion finishes',
} as const
// A stored IANA name or offset can outlive a host's or browser's time zone
// data. Decode the structure everywhere, check support when scheduling.
const storedZone = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_./:+\u2212-]+$/)
function supported(zone: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone })
    return true
  } catch {
    return false
  }
}
export const scheduleZone = storedZone.refine(supported)
export const scheduleTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
const storedTrigger = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('time'),
    cadence: z.enum(['daily', 'weekdays', 'weekly']),
    weekday: z.int().min(0).max(6),
    at: scheduleTime,
    timeZone: storedZone,
  }),
  z.strictObject({
    kind: z.literal('event'),
    event: z.enum(['task.reported', 'task.failed', 'discussion.completed']),
  }),
])
export const scheduleTrigger = storedTrigger.refine(
  (trigger) => trigger.kind === 'event' || supported(trigger.timeZone),
)
export type ScheduleTrigger = z.infer<typeof scheduleTrigger>
const config = { workflowId: id, workflowVersion: id, trigger: scheduleTrigger }
const privateRun = workflowTeam.extend({ projectVersion })
export type PrivateScheduleTeam = z.infer<typeof privateRun>

// The server resolves the same team independently at save time and on
// every trigger. Input collection and live verification always need review.
export function privateScheduleTeam(
  job: Workflow,
  state: Pick<Workspace, 'bots' | 'projects' | 'specialistScopes'>,
): PrivateScheduleTeam | undefined {
  if (job.kind !== 'research' || job.inputs.length) return
  const team = job.project ? projectMembers(job.project, state.bots, state.projects) : state.bots
  const coordinator = team.find((bot) => bot.id === 'piteser' && bot.coordinator)
  const specialists = job.specialistIds.flatMap((id) =>
    team.filter((bot) => bot.id === id && !bot.coordinator),
  )
  if (!coordinator || specialists.length !== job.specialistIds.length) return
  return privateRun.safeParse({
    coordinator,
    specialists,
    repositories: specialists.map(({ id }) => state.specialistScopes?.[id]?.repos ?? []),
    projectVersion:
      state.projects?.find((project) => project.id === job.project)?.version ?? 'initial',
  }).data
}

const change = { id, expected: id }
export const scheduleCommand = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('schedule.create'),
    ...config,
    privateRun: privateRun.optional(),
  }),
  z.strictObject({
    type: z.literal('schedule.edit'),
    ...change,
    ...config,
    privateRun: privateRun.optional(),
  }),
  z.strictObject({ type: z.literal('schedule.set'), ...change, enabled: z.boolean() }),
  z.strictObject({ type: z.literal('schedule.delete'), ...change }),
  z.strictObject({ type: z.literal('schedule.prepare'), ...change }),
])
export type ScheduleCommand = z.infer<typeof scheduleCommand>

export const schedule = z.strictObject({
  id,
  version: id,
  ...config,
  trigger: storedTrigger,
  privateRunKey: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  title: z.string().min(1).max(200),
  project: projectKey.optional(),
  enabled: z.boolean(),
  blocked: z.boolean(),
  nextAt: z.int().optional(),
  through: z.int().nonnegative(),
  retry: z
    .strictObject({
      category: z.enum(['storage', 'workflow', 'calendar', 'check']),
      attempts: z.int().positive(),
      failedAt: z.int(),
      retryAt: z.int(),
      since: z.int(),
      sourceRevision: z.int().positive().optional(),
    })
    .optional(),
  history: z
    .array(
      z.strictObject({
        at: z.int(),
        sequence: z.int().nonnegative().optional(),
        dueAt: z.int().optional(),
        reason: scheduleOccurrence.shape.reason,
        outcome: z.enum(['prepared', 'pending', 'unavailable', 'started', 'running']),
        sourceRevision: z.int().positive().optional(),
        deferred: z.enum(['capacity', 'model']).optional(),
        questionId: id.optional(),
      }),
    )
    .max(12),
})
export type Schedule = z.infer<typeof schedule>

// An absolute receipt can still be shown on devices missing the rule's
// time zone. Never substitute another zone for a cadence calculation.
export function formatScheduleTime(
  instant: number,
  timeZone: string | undefined,
  locale?: string,
  timeStyle: 'short' | 'long' = 'short',
) {
  const date = new Date(instant)
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle, timeZone }).format(
      date,
    )
  } catch (error) {
    if (!(error instanceof RangeError) || !timeZone) throw error
    return date.toUTCString()
  }
}

// Legacy receipts have no stored sequence. Their original links count
// checks at the same instant, starting at zero with the oldest.
export function checkSequence(history: Schedule['history'], index: number) {
  const { sequence, at } = history[index]!
  return sequence ?? history.slice(index + 1).filter((item) => item.at === at).length
}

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
