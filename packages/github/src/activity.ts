import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { InboundEvent } from '@piteser/core'
import type { GitHubDetails, GitHubKind } from '@piteser/core/github'
import type { GitHubApi } from './client.ts'

export const id = z.int().positive()
export const sha = z.string().regex(/^[0-9a-f]{40}$/)
export const date = z.iso.datetime({ offset: true })
export const user = z.object({ login: z.string().min(1), type: z.string().optional() }).nullish()
export const reference = z.object({ name: z.string().min(1), commit: z.object({ sha }) })
export const checkpoint = z.object({
  at: z.int().nonnegative(),
  pending: z.array(id).optional(),
  refs: z.array(reference).optional(),
})
type Activity = {
  kind: GitHubKind
  id: number | string
  actor?: z.infer<typeof user>
  time?: string | undefined
  text: string
  details: GitHubDetails
  // Ref mutations have no provider ID or time. The prior durable sample
  // distinguishes a re-created ref from a replay of the same transition.
  transition?: number
  statusId?: number
}
export type Poll = (
  api: GitHubApi,
  previous: z.infer<typeof checkpoint>,
  emit: (item: Activity) => void,
) => Promise<Pick<z.infer<typeof checkpoint>, 'pending' | 'refs'> | void>

export function receipt({ account, repo }: GitHubApi, item: Activity): InboundEvent {
  const { kind, actor, details } = item
  const messageId = String(item.id)
  const text = item.text.slice(0, 65_536)
  const occurredAt = item.time ? Date.parse(item.time) : null
  const version = createHash('sha256')
    .update(JSON.stringify([messageId, occurredAt, item.transition, item.statusId, details, text]))
    .digest('hex')
  return {
    source: 'github',
    accountId: account,
    channelId: repo.full_name,
    kind,
    eventId: [repo.id, kind, version].join(':'),
    threadId: details.number ? '#' + details.number : kind + ':' + messageId,
    messageId,
    senderId: actor?.login ?? 'GitHub',
    senderKind: !actor ? 'system' : actor.type === 'Bot' ? 'bot' : 'human',
    occurredAt,
    text,
    github: details,
    attachments: [],
  }
}

// A small overlap handles equal timestamps, delayed indexing, and changes
// made while the previous request was paging through a repository.
export const overlap = 120_000
export const since = (previous: z.infer<typeof checkpoint>) => previous.at - overlap
export const iso = (at: number) => new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z')
