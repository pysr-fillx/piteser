import { z } from 'zod'
import { id } from './contracts.ts'

const target = {
  kind: z.enum(['thread', 'discussion']),
  id,
  revision: z.int().positive(),
}

export const resultMark = z.strictObject({ ...target, entryId: id, failed: z.boolean() })
export type ResultMark = z.infer<typeof resultMark>
export const resultSeen = z.strictObject({ type: z.literal('result.seen'), ...target })

const position = z.strictObject({
  createdAt: z.number(),
  turnId: id,
  side: z.enum(['prompt', 'reply']),
})
export const historySearch = z.strictObject({
  query: z.string().trim().min(1).max(120),
  after: position.optional(),
})
export type HistoryQuery = z.infer<typeof historySearch>
export type HistoryHit = z.infer<typeof position> & {
  threadId: string
  before: string
  match: string
  after: string
}
export type HistoryPage = { hits: HistoryHit[]; next?: z.infer<typeof position> }
