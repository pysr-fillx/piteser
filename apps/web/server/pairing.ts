import { createHash, randomBytes } from 'node:crypto'
import { closeSync, constants, fchmodSync, mkdirSync, openSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const cookieName = '__Host-piteser'
export const sessionSeconds = 30 * 86400
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

export const sessionId = digest

export function pairingSettings(directory: string, env: NodeJS.ProcessEnv) {
  const url = URL.parse(env.PITESER_PUBLIC_ORIGIN?.trim() ?? '')
  if (!url || url.protocol !== 'https:' || url.href !== url.origin + '/')
    throw new Error('Set PITESER_PUBLIC_ORIGIN to an HTTPS origin.')
  const file = env.PITESER_PAIRING_DB?.trim() || join(directory, 'pairing.sqlite')
  return { origin: url.origin, file }
}

// The previous paired app used these same two tables, cookie and expiry rules.
// An upgrade can keep existing devices without importing any workspace history.
export class Pairing {
  private readonly db: DatabaseSync
  readonly origin: string
  constructor(settings: ReturnType<typeof pairingSettings>) {
    this.origin = settings.origin
    mkdirSync(dirname(settings.file), { recursive: true, mode: 0o700 })
    const fd = openSync(
      settings.file,
      constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
      0o600,
    )
    try {
      fchmodSync(fd, 0o600)
    } finally {
      closeSync(fd)
    }
    this.db = new DatabaseSync(settings.file, { timeout: 1500 })
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS pairing (
          slot INTEGER PRIMARY KEY CHECK (slot=1), hash TEXT NOT NULL, expires INTEGER NOT NULL,
          remaining INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, expires INTEGER NOT NULL) STRICT;
      `)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  issue() {
    const code = randomBytes(6).toString('hex').toUpperCase()
    this.db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now())
    this.db
      .prepare('INSERT OR REPLACE INTO pairing VALUES(1, ?, ?, 6)')
      .run(digest(code), Date.now() + 5 * 60_000)
    return [code.slice(0, 4), code.slice(4, 8), code.slice(8)].join('-')
  }

  pair(code: string) {
    const normalized = code.toUpperCase().replace(/[\s-]/g, '')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const match = this.db
        .prepare('DELETE FROM pairing WHERE hash=? AND expires>? AND remaining>0')
        .run(digest(normalized), Date.now())
      let token: string | undefined
      if (match.changes) {
        token = randomBytes(32).toString('base64url')
        this.db
          .prepare('INSERT INTO sessions VALUES(?,?)')
          .run(digest(token), Date.now() + sessionSeconds * 1000)
      } else {
        this.db.exec('UPDATE pairing SET remaining=remaining-1 WHERE remaining>0')
      }
      this.db.exec('COMMIT')
      return token
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  active(token: string | undefined) {
    return !!token && this.activeId(digest(token))
  }

  activeId(id: string) {
    return Boolean(
      this.db.prepare('SELECT 1 FROM sessions WHERE id=? AND expires>?').get(id, Date.now()),
    )
  }

  revoke(token: string) {
    this.db.prepare('DELETE FROM sessions WHERE id=?').run(digest(token))
  }

  close() {
    this.db.close()
  }
}

export function deviceToken(header: string | undefined) {
  const prefix = cookieName + '='
  return header
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length)
}

export function deviceCookie(token: string) {
  return `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${token ? sessionSeconds : 0}; Secure`
}
