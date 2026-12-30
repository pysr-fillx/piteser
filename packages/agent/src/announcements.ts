import {
  releaseProject,
  type AnnouncementReceipt,
  type ReleaseProject,
} from '@piteser/core/releases'
import { announceRelease, type ReleaseSource, type Target } from './announcements/publish.ts'
import type { Store } from './store.ts'

export { announceRelease, type ReleaseSource } from './announcements/publish.ts'
export { writePost } from './announcements/writing.ts'

// Replaying the private ledger repairs an interrupted projection. The
// Operations journal is read-only evidence and cannot trigger another send.
export function recordAnnouncement(store: Store, receipt: AnnouncementReceipt) {
  const id = receipt.project + '.' + receipt.releaseId
  if (store.read('announcement', id)) return
  store.commit(null, {
    type: `announcement.${receipt.status}`,
    announcement: { ...receipt, id },
  })
}

type DeliveryLedger = {
  target: (project: ReleaseProject) => Target | undefined
  receiptsAfter: (cursor: number) => { cursor: number; receipt: AnnouncementReceipt }[]
}

// Retry failures independently for each connection. A new grant starts a
// new window and never inherits the previous account's backoff.
export function announcementWorker(
  store: Store,
  source: ReleaseSource,
  write: (key: ReleaseProject, body: string) => Promise<string | undefined>,
  signal: AbortSignal,
) {
  const failures = new Map<ReleaseProject, { grantId: string; retryAt: number; wait: number }>()
  let cursor = 0
  return async function poll(ledger: DeliveryLedger) {
    const results = await Promise.allSettled(
      releaseProject.options.map(async (project) => {
        const target = ledger.target(project)
        if (!target) return
        const { grantId } = target
        const failed = failures.get(project)
        const previous = failed?.grantId === grantId ? failed : undefined
        if (previous && previous.retryAt > Date.now()) return
        try {
          await announceRelease(target, source, write)
          failures.delete(project)
        } catch {
          if (signal.aborted) return
          const wait = Math.min((previous?.wait ?? 60000) * 2, 3600000)
          failures.set(project, { grantId, retryAt: Date.now() + wait, wait })
          target.notice('Check GitHub access, the model and X authorization. Retrying later.')
        }
      }),
    )
    // Wait for all claims to settle before projecting. A claim still marked
    // unknown after a crash stays blocked, with no automatic retry.
    for (const row of ledger.receiptsAfter(cursor)) {
      recordAnnouncement(store, row.receipt)
      cursor = row.cursor
    }
    const failure = results.find((result) => result.status === 'rejected')
    if (failure) throw failure.reason
  }
}
