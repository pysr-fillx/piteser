import { projectNames } from '@piteser/core'
import type { WorkItem } from '@piteser/core/operations/work'
import type { Store } from '../../store.ts'

const outcomes = {
  posted: { status: 'completed', detail: 'X confirmed publication.' },
  rejected: { status: 'failed', detail: 'X rejected the post. Check the local receipt.' },
  unknown: {
    status: 'blocked',
    detail: 'Delivery unconfirmed. Check the X timeline before taking action.',
  },
  skipped: { status: 'cancelled', detail: 'No suitable public announcement.' },
  duplicate: { status: 'cancelled', detail: 'Skipped because this text was already claimed.' },
} as const

// An outbound announcement has no originating chat or reply action.
export function projectAnnouncements(store: Store): WorkItem[] {
  return store.list('announcement').map(({ id, project, tag, status, attemptedAt }) => ({
    kind: 'announcement',
    id,
    project,
    source: 'release',
    automation: { kind: 'release', id: project },
    title: projectNames[project] + ' ' + tag + ' on X',
    ...outcomes[status],
    createdAt: attemptedAt,
    updatedAt: attemptedAt,
    facts: [{ name: 'Production release', value: tag }],
    agents: [],
    aliases: [],
    prerequisites: [],
  }))
}
