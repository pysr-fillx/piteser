import {
  classificationCall,
  type ClassificationCall,
} from '@piteser/core/operations/classification'
import type { Store } from './store.ts'

type Attempt = { id: string; runId: string; call: ClassificationCall }
type Review = { version: number; reason: string }

// Only the journal is retried. Never retain a prompt, grant, delivery
// callback or delegation request. A delayed verdict cannot authorize work.
export class SlackClassifications {
  private readonly store: Store
  private readonly outcomes = new Map<string, Attempt>()
  private readonly reviews = new Map<string, Review>()
  private timer: NodeJS.Timeout | undefined
  private closed = false

  constructor(store: Store) {
    this.store = store
    // A process can stop while the journal rejects writes. Prefer the exact
    // provider result to an interruption only for the matching running call.
    const pending = store.db
      .prepare(`
      SELECT c.id, p.data FROM entities c
      LEFT JOIN pending_classifications p ON p.receipt=c.id AND p.run=c.data->>'runId'
      WHERE c.kind='slackClassification' AND c.data->>'$.call.status'='running'
    `)
      .all()
    for (const row of pending) {
      const attempt = store.read('slackClassification', String(row.id))!
      const call: ClassificationCall = row.data
        ? classificationCall.parse(JSON.parse(String(row.data)))
        : { ...attempt.call, status: 'interrupted', routing: { interrupted: 'restart' } }
      this.finish({ ...attempt, call })
    }
  }

  record(id: string, runId: string, call: ClassificationCall) {
    const attempt = { id, runId, call }
    if (call.status === 'running') {
      this.store.commit(null, {
        type: 'slack.classification_started',
        slackClassification: attempt,
      })
    } else if (!this.finish(attempt)) {
      // Stop routing immediately, even if a later retry succeeds.
      throw new Error('Could not save the Slack classification.')
    }
  }

  private finish(attempt: Attempt) {
    const { id, runId, call } = attempt
    try {
      const active = this.store.read('slackClassification', id)
      const current = active?.runId === runId && active.call.status === 'running'
      if (current)
        this.store.commit(null, {
          type: 'slack.classification_finished',
          slackClassification: attempt,
        })
      this.outcomes.delete(runId)
      return current
    } catch {
      this.outcomes.set(runId, attempt)
      // If SQLite can still accept a receipt, keep it across restart. Store
      // removes it in the same transaction as the terminal journal event.
      try {
        this.store.db
          .prepare('INSERT OR IGNORE INTO pending_classifications(run,receipt,data) VALUES(?,?,?)')
          .run(runId, id, JSON.stringify(classificationCall.parse(call)))
      } catch {
        // The whole store may be unavailable. Keep the same result in memory.
      }
      this.retry()
      return false
    }
  }

  review(id: string, version: number, reason: string) {
    try {
      const item = this.store.read('slackRequest', id)
      if (item?.status === 'pending' && item.version === version && item.deciding)
        this.store.commit(null, {
          type: 'slack.review_requested',
          slackRequest: { ...item, deciding: false, reason, updatedAt: Date.now() },
        })
      this.reviews.delete(id)
    } catch {
      // A failed fallback must not reject the classifier queue. Reread the
      // current receipt on retry so a manual reply or dismissal always wins.
      this.reviews.set(id, { version, reason })
      this.retry()
    }
  }

  private retry() {
    if (this.timer || this.closed) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.flush()
    }, 5000).unref()
  }

  private flush() {
    for (const attempt of this.outcomes.values()) this.finish(attempt)
    for (const [id, { version, reason }] of this.reviews) this.review(id, version, reason)
  }

  close() {
    this.closed = true
    clearTimeout(this.timer)
    this.flush()
  }
}
