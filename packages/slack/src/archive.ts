import type { DatabaseSync } from 'node:sqlite'
import type { SlackDm } from './direct.ts'
import {
  SlackReadError,
  type SlackMessage,
  type SlackPage,
  type SlackPersonal,
} from './personal.ts'
import {
  archiveDatabase,
  order,
  searchArchive,
  storeMessages,
  transaction,
  type ArchiveQuery,
} from './archive-store.ts'

export type { ArchivePage, ArchiveQuery } from './archive-store.ts'
export type SlackWorkspace = SlackPersonal & { archive?: SlackArchive; dm?: SlackDm }
export type ArchiveAction = 'start' | 'pause' | 'resume' | 'clear'
export type ArchiveStatus = {
  mode: 'off' | 'running' | 'paused' | 'blocked'
  rooms: number
  complete: number
  listed: boolean
  threads: number
  messages: number
  failures: number
  retryAt: number
  updated: number
}

const minute = 60_000
const day = 1440 * minute
const kinds = ['rooms', 'people', 'history', 'recent', 'replies'] as const
type Kind = (typeof kinds)[number]
const method = (kind: Kind) => (kind === 'recent' ? 'history' : kind)
type Job = {
  kind: Kind
  channel: string
  thread: string
  failures: number
  page: string
}
type Progress = {
  started?: number | undefined
  cursor?: string | undefined
  boundary?: string
  resume?: string | undefined
  stop?: string | undefined
}

export class SlackArchive {
  private readonly db: DatabaseSync
  private readonly slack: SlackPersonal
  private readonly now: () => number
  private timer: NodeJS.Timeout | undefined
  private busy = false
  private closed = false
  private generation = 0
  private scheduled = false
  private storageError = false

  constructor(directory: string, slack: SlackPersonal, now = Date.now) {
    this.slack = slack
    this.now = now
    this.db = archiveDatabase(directory, slack.account.id)
    if (!slack.account.people)
      this.db.exec("DELETE FROM people; DELETE FROM jobs WHERE kind='people';")
    else if (this.db.prepare('SELECT 1 FROM sync').get()) this.enqueue('people', now())
  }

  status(): ArchiveStatus {
    const sync = this.db.prepare('SELECT * FROM sync').get()
    const mode = !sync
      ? 'off'
      : this.slack.revoked
        ? 'blocked'
        : sync.running
          ? 'running'
          : 'paused'
    const counts = this.db
      .prepare(`
      SELECT (SELECT count(*) FROM rooms) AS rooms,
        (SELECT count(*) FROM rooms WHERE done=1) AS complete,
        (SELECT count(*) FROM jobs WHERE kind='replies') AS threads,
        (SELECT count(*) FROM messages) AS messages,
        (SELECT count(*) FROM jobs WHERE failures>0) AS failures,
        (SELECT min(until_ms) FROM limits WHERE throttled=1 AND until_ms>?) AS retryAt
    `)
      .get(this.now())!
    return {
      mode,
      rooms: Number(counts.rooms),
      complete: Number(counts.complete),
      threads: Number(counts.threads),
      messages: Number(counts.messages),
      listed: !!sync?.listed,
      updated: Number(sync?.updated ?? 0),
      failures: Number(counts.failures) + Number(this.storageError),
      retryAt: Number(counts.retryAt),
    }
  }

  search(query: ArchiveQuery) {
    if (this.slack.revoked) throw new SlackReadError('Reconnect Slack Personal on the host.')
    return searchArchive(this.db, this.slack.account.ownerId, query)
  }

  control(action: ArchiveAction) {
    if (this.slack.revoked && action !== 'clear')
      throw new SlackReadError('Reconnect Slack Personal on the host.')
    const now = this.now()
    transaction(this.db, () => {
      if (action === 'clear') {
        this.db.exec(`DELETE FROM sync; DELETE FROM jobs; DELETE FROM rooms; DELETE FROM people;
          INSERT INTO words(words) VALUES ('delete-all');`)
      } else if (action === 'start') {
        const insert = this.db
          .prepare('INSERT OR IGNORE INTO sync(slot, running, updated) VALUES(1,1,0)')
          .run()
        if (insert.changes) {
          this.enqueue('rooms', now)
          if (this.slack.account.people) this.enqueue('people', now)
        }
      } else {
        this.db.prepare('UPDATE sync SET running=?').run(action === 'resume' ? 1 : 0)
      }
    })
    // A late network response must not repopulate a cleared or paused archive.
    this.generation++
    this.storageError = false
    this.wake()
    return this.status()
  }

  startWorker() {
    this.scheduled = true
    this.wake()
  }

  close() {
    this.closed = true
    this.generation++
    clearTimeout(this.timer)
    this.db.close()
  }

  private enabled() {
    return (
      !this.closed &&
      !this.slack.revoked &&
      !!this.db.prepare('SELECT running FROM sync').get()?.running
    )
  }

  private wake(delay = 0) {
    clearTimeout(this.timer)
    if (!this.scheduled || this.busy || this.closed || this.slack.revoked) return
    this.timer = setTimeout(() => {
      void this.step().then(
        (wait) => {
          this.storageError = false
          if (wait !== undefined) this.wake(wait)
        },
        () => {
          this.storageError = true
          this.wake(minute)
        },
      )
    }, delay)
    this.timer.unref()
  }

  private enqueue(kind: Kind, due: number, channel = '', thread = '') {
    this.db
      .prepare('INSERT OR IGNORE INTO jobs(kind,channel,thread,due) VALUES(?,?,?,?)')
      .run(kind, channel, thread, due)
  }

  private move(job: Job, due: number, progress: Progress = {}, failures = 0) {
    this.db
      .prepare('UPDATE jobs SET due=?,page=?,failures=? WHERE kind=? AND channel=? AND thread=?')
      .run(due, JSON.stringify(progress), failures, job.kind, job.channel, job.thread)
  }

  private gate(job: Job, now: number, retryAfter = 0) {
    const key = method(job.kind)
    const pace = key === 'rooms' || key === 'people' ? 3200 : 1500
    this.db
      .prepare('INSERT OR REPLACE INTO limits(method,until_ms,throttled) VALUES(?,?,?)')
      .run(key, now + Math.max(pace, retryAfter * 1000), retryAfter ? 1 : 0)
  }

  // One bounded request at a time. The queue, method cooldowns, message
  // writes and page checkpoints all survive listener restarts.
  async step() {
    if (this.busy || !this.enabled()) return
    const now = this.now()
    // Look at only the head of each queue, even when thousands of threads
    // share one throttled method. Prefer the oldest eligible page.
    const head = this.db.prepare('SELECT * FROM jobs WHERE kind=? ORDER BY due, rowid LIMIT 1')
    const gate = this.db.prepare('SELECT until_ms FROM limits WHERE method=?')
    let job: (Job & { due: number }) | undefined
    let next = now + minute
    for (const kind of kinds) {
      const row = head.get(kind) as typeof job
      if (!row) continue
      const due = Math.max(row.due, Number(gate.get(method(kind))?.until_ms ?? 0))
      if (due <= now && (!job || row.due < job.due)) job = row
      next = Math.min(next, due)
    }
    if (!job) return Math.max(50, next - now)
    const generation = this.generation
    this.busy = true
    try {
      const page: Progress = JSON.parse(job.page)
      page.started ??= now
      let commit: (now: number) => void
      try {
        commit = await this.fetchPage(job, page)
      } catch (error) {
        if (generation === this.generation) transaction(this.db, () => this.retry(job, page, error))
        return 50
      }
      if (generation === this.generation && this.enabled()) {
        transaction(this.db, () => {
          const finished = this.now()
          this.gate(job, finished)
          commit(finished)
          this.db.prepare('UPDATE sync SET updated=?').run(finished)
        })
      }
      return 50
    } finally {
      this.busy = false
    }
  }

  private retry(job: Job, page: Progress, error: unknown) {
    const now = this.now()
    const issue = error instanceof SlackReadError ? error : undefined
    this.gate(job, now, issue?.retryAfter)
    if (issue?.retryAfter || issue?.reason === 'auth') return
    if (issue?.reason === 'cursor' && page.cursor) {
      // Slack cursors expire. Directory reads can replay safely. Message
      // reads continue from the last exact timestamp in the proper direction.
      const resume = page.resume
      this.move(
        job,
        now,
        resume ? { ...page, cursor: undefined, boundary: resume } : { stop: page.stop },
      )
      return
    }
    if (issue?.reason === 'denied' && job.channel) {
      this.db.prepare('DELETE FROM rooms WHERE id=?').run(job.channel)
      return
    }
    if (issue?.reason === 'thread' && job.thread) {
      this.finishThread(job)
      return
    }
    this.move(job, now + Math.min(30 * minute, 5000 * 2 ** job.failures), page, job.failures + 1)
  }

  private finishThread(job: Job, started?: number) {
    // Broadcast replies may also be independently visible in the channel.
    // Keep them while either Slack endpoint still returns the message.
    this.db
      .prepare(
        'UPDATE messages SET reply_seen=0 WHERE channel=? AND thread=? AND reply_seen>0 AND reply_seen<?',
      )
      .run(job.channel, job.thread, started ?? Number.MAX_SAFE_INTEGER)
    this.db
      .prepare(
        'DELETE FROM messages WHERE channel=? AND thread=? AND history_seen=0 AND reply_seen=0',
      )
      .run(job.channel, job.thread)
    this.db
      .prepare("DELETE FROM jobs WHERE kind='replies' AND channel=? AND thread=?")
      .run(job.channel, job.thread)
  }

  private async fetchPage(job: Job, progress: Progress): Promise<(now: number) => void> {
    const { kind, channel, thread } = job
    const { cursor, boundary, started } = progress
    if (kind === 'rooms' || kind === 'people') {
      const page =
        kind === 'rooms' ? await this.slack.rooms(cursor) : await this.slack.people(cursor)
      if (cursor && page.next?.cursor === cursor)
        throw new SlackReadError('Repeated directory cursor.', undefined, 'cursor')
      return (now) => {
        for (const entry of page.items) {
          if ('type' in entry) {
            const result = this.db
              .prepare('INSERT OR IGNORE INTO rooms(id,room,seen) VALUES(?,?,?)')
              .run(entry.id, JSON.stringify(entry), now)
            if (result.changes) this.enqueue('history', now, entry.id)
            else
              this.db
                .prepare('UPDATE rooms SET room=?,seen=? WHERE id=?')
                .run(JSON.stringify(entry), now, entry.id)
          } else {
            this.db
              .prepare('INSERT OR REPLACE INTO people(id,name,seen) VALUES(?,?,?)')
              .run(entry.id, entry.name, now)
          }
        }
        if (page.next) this.move(job, now, { ...progress, ...page.next })
        else {
          // A partial or failed listing cannot revoke other rooms.
          this.db.prepare('DELETE FROM ' + kind + ' WHERE seen<?').run(started!)
          if (kind === 'rooms') this.db.exec('UPDATE sync SET listed=1')
          this.move(job, now + (kind === 'rooms' ? 5 * minute : day))
        }
      }
    }
    if (kind === 'recent' && !progress.stop) {
      const newest = this.db
        .prepare(
          'SELECT stamp FROM messages WHERE channel=? AND ts=thread ORDER BY stamp DESC LIMIT 1',
        )
        .get(channel)
      progress.stop = String(newest?.stamp ?? '0')
    }
    const page = await this.slack.messages({
      read: 'messages',
      channel,
      ...(thread && { thread }),
      cursor,
      boundary,
    })
    if (cursor && page.next?.cursor === cursor)
      throw new SlackReadError('Repeated message cursor.', undefined, 'cursor')
    return (now) => this.savePage(job, progress, page, now)
  }

  private savePage(job: Job, progress: Progress, page: SlackPage<SlackMessage>, now: number) {
    const { kind, channel, thread } = job
    const items = thread
      ? page.items
          .filter((item) => item.id !== thread)
          .map((item) => ({ ...item, threadId: thread }))
      : page.items
    if (!thread) {
      for (const item of items) {
        if (item.id === item.threadId && !item.replies) continue
        if (kind === 'recent' && item.id === item.threadId) {
          const row = this.db
            .prepare('SELECT message FROM messages WHERE channel=? AND ts=?')
            .get(channel, item.id)
          const prior: SlackMessage | undefined = row && JSON.parse(String(row.message))
          if (prior?.replies === item.replies && prior.latestReply === item.latestReply) continue
        }
        this.enqueue('replies', now, channel, item.threadId)
      }
      if (kind === 'history') this.enqueue('recent', now + 5 * minute, channel)
    }
    storeMessages(this.db, channel, items, now, !!thread)
    const caughtUp = kind === 'recent' && items.some((m) => order(m.id) <= progress.stop!)
    if (page.next && !caughtUp) {
      const resume = items.at(-1)?.id ?? progress.resume
      this.move(job, now, { started: progress.started, stop: progress.stop, resume, ...page.next })
      return
    }
    if (thread) {
      this.finishThread(job, progress.started)
    } else if (kind === 'history') {
      // Only a complete pass can reconcile messages removed by Slack.
      this.db
        .prepare(
          'UPDATE messages SET history_seen=0 WHERE channel=? AND history_seen>0 AND history_seen<?',
        )
        .run(channel, progress.started!)
      this.db
        .prepare('DELETE FROM messages WHERE channel=? AND history_seen=0 AND reply_seen=0')
        .run(channel)
      const stale = `channel=? AND thread NOT IN
        (SELECT thread FROM messages WHERE channel=? AND history_seen>0 AND (ts<>thread OR json_extract(message,'$.replies')>0))`
      this.db
        .prepare('DELETE FROM messages WHERE history_seen=0 AND ' + stale)
        .run(channel, channel)
      this.db.prepare("DELETE FROM jobs WHERE kind='replies' AND " + stale).run(channel, channel)
      this.db.prepare('UPDATE rooms SET done=1 WHERE id=?').run(channel)
      this.move(job, now + day)
    } else {
      this.move(job, now + 5 * minute)
    }
  }
}
