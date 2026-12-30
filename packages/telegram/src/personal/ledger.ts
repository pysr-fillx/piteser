import { createHmac, randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { EventBus } from './events.ts'
import type { Delivery } from './types.ts'

export type ScribeNotice = {
  revision: number
  key: string
  type:
    | 'account.reset'
    | 'room.approved'
    | 'room.revoked'
    | 'inbox.changed'
    | 'send.requested'
    | 'send.approved'
    | 'send.declined'
    | 'send.claimed'
    | 'send.sent'
    | 'send.failed'
    | 'send.unknown'
}

// Isolated from the workspace journal. Only keyed references, permission
// generations and send outcomes persist. No names, text, targets or sessions.
export class Ledger {
  private readonly db: DatabaseSync
  private readonly key: string
  private readonly bus = new EventBus<ScribeNotice>()
  private owner = ''

  constructor(directory: string, key: string) {
    this.key = key
    const memory = directory === ':memory:'
    if (!memory) mkdirSync(directory, { recursive: true, mode: 0o700 })
    const path = memory ? directory : join(directory, 'permissions.sqlite')
    this.db = new DatabaseSync(path)
    if (!memory) chmodSync(path, 0o600)
    this.db.exec(`
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY, token TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS grants (room TEXT PRIMARY KEY, generation TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS sends (token TEXT PRIMARY KEY, status TEXT NOT NULL, created INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS events (revision INTEGER PRIMARY KEY, type TEXT NOT NULL, token TEXT NOT NULL, created INTEGER NOT NULL) STRICT;
      DELETE FROM sends WHERE created < unixepoch() - 2592000;
      DELETE FROM events WHERE created < unixepoch() - 2592000;
    `)
    for (const row of this.db
      .prepare("SELECT token,status FROM sends WHERE status IN ('pending','approved','sending')")
      .all()) {
      if (row.status === 'pending') this.decide(String(row.token), false)
      else this.settle(String(row.token), 'unknown')
    }
  }

  digest(...parts: unknown[]) {
    return createHmac('sha256', this.key).update(JSON.stringify(parts)).digest('hex')
  }

  subscribe(listener: (notice: ScribeNotice) => void) {
    return this.bus.subscribe(listener)
  }

  private commit(type: ScribeNotice['type'], key: string, change: () => boolean) {
    let event: ScribeNotice
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (!change()) {
        this.db.exec('ROLLBACK')
        return false
      }
      const entry = this.db
        .prepare('INSERT INTO events(type,token,created) VALUES(?,?,unixepoch())')
        .run(type, key)
      event = { type, key, revision: Number(entry.lastInsertRowid) }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.bus.publish(event)
    return true
  }

  bind(account: string) {
    const token = this.digest('account', account)
    this.owner = token
    if (this.db.prepare('SELECT token FROM owner WHERE id=1').get()?.token === token) return
    this.clear()
    this.db.prepare('INSERT INTO owner VALUES(1,?)').run(token)
  }

  clear() {
    const owner = this.db.prepare('SELECT token FROM owner WHERE id=1').get()
    if (!owner) return
    this.commit('account.reset', String(owner.token), () => {
      this.db.exec('DELETE FROM grants; DELETE FROM owner;')
      return true
    })
  }

  private room(id: string) {
    return this.digest('room', this.owner, id)
  }

  grant(id: string) {
    return this.db.prepare('SELECT generation FROM grants WHERE room=?').get(this.room(id))
      ?.generation as string | undefined
  }

  grantCount() {
    return Number(this.db.prepare('SELECT count(*) AS n FROM grants').get()?.n)
  }

  access(id: string, approve: boolean) {
    const room = this.room(id)
    this.commit(approve ? 'room.approved' : 'room.revoked', room, () =>
      approve
        ? this.db.prepare('INSERT OR IGNORE INTO grants VALUES(?,?)').run(room, randomUUID())
            .changes === 1
        : this.db.prepare('DELETE FROM grants WHERE room=?').run(room).changes === 1,
    )
  }

  revokeAll() {
    const rows = this.db.prepare('SELECT room FROM grants').all()
    for (const { room } of rows)
      this.commit(
        'room.revoked',
        String(room),
        () => this.db.prepare('DELETE FROM grants WHERE room=?').run(String(room)).changes === 1,
      )
  }

  activity(id: string) {
    if (this.grant(id)) this.commit('inbox.changed', this.room(id), () => true)
  }

  request(key: string) {
    return this.commit(
      'send.requested',
      key,
      () =>
        this.db.prepare("INSERT OR IGNORE INTO sends VALUES(?, 'pending',unixepoch())").run(key)
          .changes === 1,
    )
  }

  decide(key: string, approve: boolean) {
    return this.commit(
      approve ? 'send.approved' : 'send.declined',
      key,
      () =>
        this.db
          .prepare("UPDATE sends SET status=? WHERE token=? AND status='pending'")
          .run(approve ? 'approved' : 'declined', key).changes === 1,
    )
  }

  claim(key: string) {
    return this.commit(
      'send.claimed',
      key,
      () =>
        this.db
          .prepare("UPDATE sends SET status='sending' WHERE token=? AND status='approved'")
          .run(key).changes === 1,
    )
  }

  settle(key: string, outcome: Delivery['status']) {
    this.commit(
      `send.${outcome}`,
      key,
      () =>
        this.db
          .prepare("UPDATE sends SET status=? WHERE token=? AND status IN ('approved','sending')")
          .run(outcome, key).changes === 1,
    )
  }

  uncertain(token: string) {
    const status = this.db.prepare('SELECT status FROM sends WHERE token=?').get(token)?.status
    return status === 'unknown' || status === 'sending'
  }

  close() {
    this.bus.clear()
    this.db.close()
  }
}
