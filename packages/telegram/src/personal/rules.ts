import { z } from 'zod'
import type { Message, RoomInfo } from './types.ts'

export const rules = z.strictObject({
  mode: z.enum(['off', 'propose', 'assign']),
  mentions: z.boolean(),
  requests: z.boolean(),
  commands: z.boolean(),
  replies: z.boolean(),
  owner: z.string().trim().min(1).max(80),
  context: z.boolean(),
  write: z.boolean(),
})
export type Rules = z.infer<typeof rules>
export const defaults: Rules = {
  mode: 'off',
  mentions: true,
  requests: true,
  commands: true,
  replies: true,
  owner: 'Investigator',
  context: true,
  write: true,
}

// Only this metadata can cross the boundary into shared Work. The token
// is scoped to a grant and cannot be used directly as a Telegram target.
export type WorkSignal = {
  key: string
  reason: 'manual' | 'command' | 'mention' | 'request' | 'reply'
  parent?: string
  create: boolean
  owner?: string
}
export type WorkResult = { requestId: number; workId: number | null }
export type RecordWork = (signal: WorkSignal) => WorkResult | undefined

// Interpret only new, supported human text. Group questions need to be
// addressed to the owner. No model, transcript scan or generated reply.
export function matchRule(room: RoomInfo, message: Message, policy: Rules, parent?: string) {
  if (policy.mode === 'off' || !message.incoming || message.attachment || message.editedAt) return
  const text = message.text.trim()
  if (!text || (message.outgoing && room.type !== 'saved')) return
  if (policy.commands && /^\/work\s+\S/iu.test(text)) return 'command'
  if (room.type === 'saved' || message.outgoing) return
  if (policy.replies && parent) return 'reply'
  if (policy.mentions && message.incoming.mentioned) return 'mention'
  if (
    policy.requests &&
    (room.type === 'private' || message.incoming.mentioned) &&
    /^(?:@[\w]+[,:]?\s+)?(?:(?:hi|hey|hello)[,!]?\s+)?(?:(?:(?:could|can|would|will) you (?:please )?|please )(?:help|check|look into|investigate|review|fix|send|share|confirm|update|prepare|find|explain|follow up|schedule|test|verify|resolve|deploy|create|add|take a look|tell me)\b|(?:ช่วย|รบกวน)(?:ช่วย)?(?:ดู|เช็ค|ตรวจ|แก้|หา|ส่ง|ติดตาม|ยืนยัน|อัปเดต))/iu.test(
      text,
    )
  )
    return 'request'
  return
}
