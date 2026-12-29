import { z } from 'zod'
import { scheduleTime, scheduleZone } from './schedules.ts'

export const notificationTiming = z.strictObject({
  timeZone: scheduleZone.refine((zone) => !/^[+-]/.test(zone)),
  quiet: z
    .strictObject({ start: scheduleTime, end: scheduleTime })
    .refine(({ start, end }) => start !== end)
    .nullable(),
  digestAt: scheduleTime.nullable(),
})
export type NotificationTiming = z.infer<typeof notificationTiming>

export const digestLabels = {
  replies: 'Chat replies',
  board: 'Board summaries',
  tasks: 'Task reports',
  approvals: 'Approval requests',
  questions: 'Questions and briefs',
  reviews: 'Slack reviews',
  actions: 'Completed actions',
  failures: 'Failed or uncertain outcomes',
} as const
export type DigestCategory = keyof typeof digestLabels
export type DigestSummary = {
  from: number
  at: number
  counts: Partial<Record<DigestCategory, number>>
  delivery: 'app' | 'quiet' | 'pending' | 'accepted' | 'failed'
}
export type NotificationPreferences = {
  settings: NotificationTiming | null
  nextAt: number | null
  last: { at: number; outcome: 'ready' | 'unchanged' | 'failed' } | null
  summary: DigestSummary | null
  failedPushAt: number | null
}
