import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { projectNames } from '@piteser/core'
import {
  announcementReceipt,
  releaseProject,
  type ReleaseProject,
  type ReleaseRef,
} from '@piteser/core/releases'
import type { Delivery } from './client.ts'
import { accounts, matchesAccount } from './accounts.ts'

const account = z.object({
  project: releaseProject,
  grantId: z.uuid(),
  since: z.int(),
  id: z.string(),
  username: z.string(),
  clientId: z.string(),
  refresh: z.string(),
})
type Account = z.infer<typeof account>
export type XStore = NonNullable<ReturnType<typeof openXStore>>
export class WrongAccountError extends Error {}

// Keep X credentials and receipts out of agent snapshots, chat and model input.
export function openXStore(root: string, create = false) {
  const file = join(root, 'x-announcements.sqlite')
  if (create) {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    if (!lstatSync(file, { throwIfNoEntry: false }))
      writeFileSync(file, '', { flag: 'wx', mode: 0o600 })
  }
  const info = lstatSync(file, { throwIfNoEntry: false })
  if (!info) return
  if (!info.isFile() || info.uid !== process.getuid?.() || info.mode & 0o077)
    throw new Error('X configuration must be private')
  const db = new DatabaseSync(file)
  db.exec('PRAGMA secure_delete = ON')
  if (create)
    db.exec(`
      CREATE TABLE IF NOT EXISTS connection (
        project TEXT PRIMARY KEY, grantId TEXT UNIQUE NOT NULL, since INTEGER NOT NULL,
        id TEXT NOT NULL, username TEXT NOT NULL, clientId TEXT NOT NULL, refresh TEXT NOT NULL,
        checked TEXT, notice TEXT
      );
      CREATE TABLE IF NOT EXISTS announcements (
        project TEXT NOT NULL, releaseId INTEGER NOT NULL, tag TEXT NOT NULL, sha TEXT NOT NULL, digest TEXT,
        username TEXT NOT NULL, attempted TEXT NOT NULL, status TEXT NOT NULL, postId TEXT, http INTEGER,
        PRIMARY KEY(project, tag), UNIQUE(project, releaseId), UNIQUE(project, sha), UNIQUE(project, digest)
      );
    `)
  // Earlier local ledgers stored a formatted result in one column. Preserve
  // every claim when upgrading, including sends interrupted before a receipt.
  if (db.prepare("SELECT 1 FROM pragma_table_info('announcements') WHERE name='result'").get()) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE announcements RENAME COLUMN result TO status;
      ALTER TABLE announcements ADD COLUMN postId TEXT;
      ALTER TABLE announcements ADD COLUMN http INTEGER;
      UPDATE announcements SET postId = substr(status, length('https://x.com/i/status/') + 1),
        status = 'posted' WHERE status GLOB 'https://x.com/i/status/[1-9]*';
      UPDATE announcements SET http = CAST(substr(status, length('rejected (HTTP ') + 1, 3) AS INTEGER),
        status = 'rejected' WHERE status GLOB 'rejected (HTTP 4[0-9][0-9])';
      COMMIT;
    `)
  }
  return {
    close: () => db.close(),
    connect({ project, id, username, clientId, refresh }: Omit<Account, 'grantId' | 'since'>) {
      if (!matchesAccount(project, username))
        throw new WrongAccountError(
          'Sign in to @' + accounts[project] + ' for ' + projectNames[project] + '.',
        )
      db.prepare('INSERT OR REPLACE INTO connection VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)').run(
        project,
        randomUUID(),
        Date.now(),
        id,
        accounts[project],
        clientId,
        refresh,
      )
    },
    disconnect(key: ReleaseProject) {
      db.prepare('DELETE FROM connection WHERE project = ?').run(key)
    },
    account(key: ReleaseProject) {
      const row = db
        .prepare("SELECT * FROM connection WHERE project = ? AND refresh != ''")
        .get(key)
      return row && account.parse(row)
    },
    pause(grantId: string) {
      db.prepare(
        "UPDATE connection SET refresh = '', checked = ?, notice = ? WHERE grantId = ?",
      ).run(new Date().toISOString(), 'Posting paused. Reconnect the intended X account.', grantId)
    },
    rotate(grant: Account, refresh: string) {
      return (
        db
          .prepare('UPDATE connection SET refresh = ? WHERE grantId = ? AND refresh = ?')
          .run(refresh, grant.grantId, grant.refresh).changes === 1
      )
    },
    seen(key: ReleaseProject, tag: string, sha: string, releaseId?: number) {
      return !!db
        .prepare(
          'SELECT 1 FROM announcements WHERE project = ? AND (tag = ? OR sha = ? OR releaseId = ?)',
        )
        .get(key, tag, sha, releaseId ?? null)
    },
    // Recheck the exact grant and reserve the release before any request to
    // publish. A crash leaves an unknown outcome and cannot replay a send.
    claim(grant: Account, release: ReleaseRef, post: string | undefined) {
      const digest = post
        ? createHash('sha256').update(post.normalize().replace(/\s+/gu, ' ')).digest('hex')
        : null
      const reserve = db.prepare(`INSERT OR IGNORE INTO announcements
          (project, releaseId, tag, sha, digest, username, attempted, status)
          SELECT project, ?, ?, ?, ?, username, ?, ? FROM connection
          WHERE project = ? AND grantId = ? AND id = ? AND username = ? COLLATE NOCASE AND refresh != ''`)
      const insert = (hash: string | null, status: string) =>
        reserve.run(
          release.id,
          release.tag,
          release.sha,
          hash,
          new Date().toISOString(),
          status,
          grant.project,
          grant.grantId,
          grant.id,
          accounts[grant.project],
        )
      if (insert(digest, post ? 'unknown' : 'skipped').changes === 1) return !!post
      if (digest) insert(null, 'duplicate')
      return false
    },
    finish(key: ReleaseProject, tag: string, delivery: Delivery) {
      db.prepare(
        'UPDATE announcements SET status = ?, postId = ?, http = ? WHERE project = ? AND tag = ?',
      ).run(
        delivery.status,
        delivery.status === 'posted' ? delivery.postId : null,
        delivery.status === 'rejected' ? delivery.http : null,
        key,
        tag,
      )
    },
    notice(grantId: string, message: string) {
      db.prepare('UPDATE connection SET checked = ?, notice = ? WHERE grantId = ?').run(
        new Date().toISOString(),
        message,
        grantId,
      )
    },
    // Read completed checks between polls only. An interrupted claim is
    // deliberately indistinguishable from an unconfirmed response.
    receiptsAfter: (cursor: number) => {
      return db
        .prepare(`SELECT rowid, project, releaseId, tag, attempted, status
          FROM announcements WHERE rowid > ? ORDER BY rowid`)
        .all(cursor)
        .map((row) => ({
          cursor: Number(row.rowid),
          receipt: announcementReceipt.parse({
            project: row.project,
            releaseId: row.releaseId,
            tag: row.tag,
            attemptedAt: Date.parse(String(row.attempted)),
            status: row.status,
          }),
        }))
    },
    status() {
      return {
        connections: db.prepare('SELECT project, username, checked, notice FROM connection').all(),
        receipts: db
          .prepare(`SELECT attempted, project, username, tag, sha,
            CASE status WHEN 'posted' THEN 'https://x.com/i/status/' || postId
              WHEN 'rejected' THEN 'rejected (HTTP ' || http || ')' ELSE status END AS result
            FROM announcements ORDER BY rowid DESC LIMIT 20`)
          .all(),
      }
    },
  }
}
