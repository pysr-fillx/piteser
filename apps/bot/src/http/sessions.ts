import { createHash, randomBytes } from 'node:crypto'
import { AgentError, type Store } from '@piteser/agent'

const lifetime = 30 * 86400
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const normalize = (code: string) => code.toUpperCase().replace(/[\s-]/g, '')

export class Sessions {
  private readonly db: Store['db']
  constructor(store: Store) {
    this.db = store.db
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pairing (
        slot INTEGER PRIMARY KEY CHECK (slot=1), hash TEXT NOT NULL, expires INTEGER NOT NULL,
        remaining INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, expires INTEGER NOT NULL) STRICT;
    `)
    this.expire()
  }

  // Only the interactive CLI prints this code. No secrets in logs or URLs.
  issue() {
    const code = randomBytes(6).toString('hex').toUpperCase()
    this.db
      .prepare('INSERT OR REPLACE INTO pairing VALUES(1, ?, ?, 6)')
      .run(digest(code), Date.now() + 5 * 60000)
    return [code.slice(0, 4), code.slice(4, 8), code.slice(8)].join('-')
  }

  expire() {
    this.db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now())
    this.db.prepare('DELETE FROM pairing WHERE expires<=? OR remaining<=0').run(Date.now())
  }

  pair(code: string, secure: boolean) {
    const token = randomBytes(32).toString('base64url')
    this.db.exec('BEGIN IMMEDIATE')
    let ok = false
    try {
      const result = this.db
        .prepare('DELETE FROM pairing WHERE hash=? AND expires>? AND remaining>0')
        .run(digest(normalize(code)), Date.now())
      if (result.changes) {
        this.db
          .prepare('INSERT INTO sessions VALUES(?,?)')
          .run(digest(token), Date.now() + lifetime * 1000)
        ok = true
      } else this.db.exec('UPDATE pairing SET remaining=remaining-1 WHERE remaining>0')
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    if (!ok)
      throw new AgentError(
        'That code is invalid or expired. Generate a new code and try again.',
        401,
      )
    return cookie(token, secure)
  }

  current(header: string | undefined, secure: boolean) {
    const name = cookieName(secure) + '='
    const value = header
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(name))
      ?.slice(name.length)
    if (!value) return
    const id = digest(value)
    if (this.active(id)) return id
  }

  active(id: string) {
    return Boolean(
      this.db.prepare('SELECT 1 FROM sessions WHERE id=? AND expires>?').get(id, Date.now()),
    )
  }

  revokeAll() {
    this.db.exec('BEGIN IMMEDIATE; DELETE FROM pairing; DELETE FROM sessions; COMMIT')
  }

  revoke(id: string, secure: boolean) {
    this.db.prepare('DELETE FROM sessions WHERE id=?').run(id)
    return cookie('', secure)
  }
}
function cookieName(secure: boolean) {
  return secure ? '__Host-piteser' : 'piteser'
}
function cookie(value: string, secure: boolean) {
  return `${cookieName(secure)}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${value ? lifetime : 0}${secure ? '; Secure' : ''}`
}
