import { createHash, randomUUID } from 'node:crypto'
import { chmodSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { AgentError } from '@piteser/agent'
import { EventBus, attachmentLimits, type Attachment } from '@piteser/core'
import { normalizeAttachment, validateAttachment } from '@piteser/core/file-check'
import { stableId, type DirectMessage } from './handler.ts'

type Source = DirectMessage['source']
type Conversation = readonly [string, string]
type Uploaded = { name: string; type: string; bytes: Uint8Array }
export type RemoteFile = { ref: string; name: string; type: string; size: number }
export type ChannelTransfer = {
  source: Source
  account: DirectMessage['account']
  read: boolean
  send: boolean
  download: (file: RemoteFile, destination: Conversation) => Promise<Uint8Array>
  upload: (
    destination: Conversation,
    file: Uploaded,
    text: string,
    valid: () => boolean,
  ) => Promise<'sent' | 'failed' | 'unknown'>
}
export type Paired = { session: string; active: () => boolean }
type Link = {
  id: string
  source: Source
  transfer: ChannelTransfer
  destination: Conversation
  updatedAt: number
}
type Preview = {
  revision: string
  id: string
  file: Uploaded
  text: string
  expiresAt: number
  transfer: ChannelTransfer
}
type Event = {
  type:
    | 'file.received'
    | 'file.requested'
    | 'file.declined'
    | 'file.approved'
    | 'file.claimed'
    | 'file.failed'
    | 'file.sent'
    | 'file.unknown'
  key: string
}
type Delivery = { status: 'sent' | 'failed' | 'unknown' | 'denied' }
type Work = {
  run: () => Promise<Delivery>
  resolve: (result: Delivery) => void
  reject: (error: unknown) => void
}

const conversation = z.string().regex(/^[a-f0-9]{64}$/)
const draft = z.strictObject({
  id: conversation,
  text: z
    .string()
    .max(1024)
    .refine((s) => s.isWellFormed() && !s.includes('\0') && !s.includes('\r')),
})
const decision = z.strictObject({ id: conversation, revision: z.uuid(), approve: z.boolean() })
const digest = (...parts: string[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const disabled = { enabled: false, read: false, send: false }
const expired = () =>
  new AgentError('This file review expired or changed. Review the file again.', 409)
const gone = () => new AgentError('This conversation or file is unavailable.', 404)

// The owner inbox is deliberately separate from chat history. Only references
// observed on an authenticated DM are eligible. No caption, URL, upload bytes
// or provider credential is saved here or supplied to a model.
export class ChannelFiles {
  private readonly db: DatabaseSync
  private readonly transfers = new Map<Source, ChannelTransfer>()
  private readonly previews = new Map<string, Preview>()
  private readonly bus = new EventBus<Event>()
  private readonly pending = new Map<string, Work>()
  private readonly running = new Set<Promise<Delivery>>()
  private readonly now: () => number
  private closing = false

  constructor(directory: string, now: () => number = Date.now) {
    this.now = now
    const path = directory === ':memory:' ? directory : join(directory, 'channel-files.sqlite')
    this.db = new DatabaseSync(path)
    if (directory !== ':memory:') chmodSync(path, 0o600)
    this.db.exec(`
      PRAGMA secure_delete = ON;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY, source TEXT NOT NULL, destination TEXT NOT NULL, updated INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS entries(id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, data TEXT NOT NULL, created INTEGER NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS by_room ON entries(room,created DESC);
      CREATE TABLE IF NOT EXISTS receipts(token TEXT PRIMARY KEY, status TEXT NOT NULL, created INTEGER NOT NULL) STRICT;
      UPDATE receipts SET status='file.unknown' WHERE status IN ('file.approved','file.claimed');
      UPDATE receipts SET status='file.declined' WHERE status='file.requested';
    `)
    this.expire(() => false)
    this.bus.subscribe(({ type, key }) => {
      if (type !== 'file.approved') return
      const job = this.pending.get(key)
      if (!job) return
      this.pending.delete(key)
      const call = Promise.resolve().then(job.run)
      this.running.add(call)
      void call.then(job.resolve, job.reject).finally(() => this.running.delete(call))
    })
  }

  subscribe(listener: (event: Event) => void) {
    return this.bus.subscribe(listener)
  }

  bind(transfer: ChannelTransfer) {
    // A reconnect or changed account must invalidate a review even if the
    // original account comes back before the owner presses Send.
    for (const [session, preview] of this.previews)
      if (preview.transfer.source === transfer.source) this.forget(session)
    this.transfers.set(transfer.source, transfer)
  }

  observe(source: Source, destination: Conversation, deliveryId: string, files: RemoteFile[] = []) {
    const transfer = this.transfers.get(source)
    if (this.closing || !transfer) return
    const id = stableId(source, transfer.account, destination)
    const token = stableId(source, transfer.account, deliveryId)
    const now = this.now()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (
        !this.db
          .prepare("INSERT OR IGNORE INTO receipts VALUES(?,'file.received',?)")
          .run(token, now).changes
      ) {
        this.db.exec('ROLLBACK')
        return
      }
      this.db
        .prepare(`INSERT INTO rooms VALUES(?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET updated=excluded.updated`)
        .run(id, source, JSON.stringify(destination), now)
      let total = 0
      const accepted = new Set<string>()
      for (const file of files) {
        if (!transfer.read || accepted.size >= attachmentLimits.count) break
        if (accepted.has(file.ref)) continue
        let metadata
        try {
          metadata = normalizeAttachment(file)
        } catch {
          continue
        }
        if (!file.ref || file.ref.length > 512 || total + metadata.size > attachmentLimits.total)
          continue
        total += metadata.size
        accepted.add(file.ref)
        this.db
          .prepare('INSERT INTO entries VALUES(?,?,?,?)')
          .run(randomUUID(), id, JSON.stringify({ ...metadata, ref: file.ref }), now)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.bus.publish({ type: 'file.received', key: token })
  }

  private link(id: string): Link | undefined {
    if (this.closing) return
    const row = this.db.prepare('SELECT * FROM rooms WHERE id=?').get(id)
    if (!row) return
    const source = String(row.source) as Source
    const transfer = this.transfers.get(source)
    if (!transfer) return
    const destination = JSON.parse(String(row.destination)) as Conversation
    if (stableId(source, transfer.account, destination) !== id) return
    return { id, source, transfer, destination, updatedAt: Number(row.updated) }
  }

  private target({ id, source, transfer, destination, updatedAt }: Link) {
    const [workspace, , owner] = transfer.account
    const [chat, thread] = destination
    return {
      id,
      source,
      updatedAt,
      recipient:
        source === 'slack'
          ? 'Slack owner ' + owner + ' · ' + workspace
          : 'Telegram owner ' + chat + ' · bot ' + workspace,
      thread:
        source === 'slack'
          ? chat + ' · thread ' + thread
          : thread === 'main'
            ? 'Direct chat'
            : 'Topic ' + thread,
    }
  }

  list() {
    const status = (source: Source) => {
      const transfer = this.transfers.get(source)
      return transfer ? { enabled: true, read: transfer.read, send: transfer.send } : disabled
    }
    const conversations = this.db
      .prepare('SELECT id FROM rooms ORDER BY updated DESC,rowid DESC LIMIT 100')
      .all()
      .flatMap((row) => {
        const room = this.link(String(row.id))
        if (!room) return []
        const files = !room.transfer.read
          ? []
          : this.db
              .prepare(
                'SELECT id,data FROM entries WHERE room=? ORDER BY created DESC,rowid DESC LIMIT 100',
              )
              .all(room.id)
              .map((entry) => {
                const { name, type, size } = JSON.parse(String(entry.data)) as Attachment
                return { id: String(entry.id), name, type, size }
              })
        return [{ ...this.target(room), files }]
      })
    return { capabilities: { slack: status('slack'), telegram: status('telegram') }, conversations }
  }

  async download(id: string, auth: Paired) {
    if (!auth.active() || this.closing) throw gone()
    const row = this.db.prepare('SELECT data,room FROM entries WHERE id=?').get(id)
    const room = row && this.link(String(row.room))
    if (!row || !room) throw gone()
    if (!room.transfer.read)
      throw new AgentError('File downloads are unavailable. Check channel permissions.', 403)
    try {
      const metadata = JSON.parse(String(row.data)) as RemoteFile
      const bytes = await room.transfer.download(metadata, room.destination)
      if (
        bytes.byteLength !== metadata.size ||
        !auth.active() ||
        this.link(room.id)?.transfer !== room.transfer
      )
        throw gone()
      const attachment = validateAttachment({ ...metadata, bytes })
      return { attachment, bytes }
    } catch {
      throw new AgentError(
        'Could not download this file. Check its availability and permissions.',
        409,
      )
    }
  }

  private key(session: string, preview: { id: string; revision: string }) {
    return digest(session, preview.id, preview.revision)
  }

  private change(key: string, type: Event['type'], previous?: Event['type']) {
    const result = previous
      ? this.db
          .prepare('UPDATE receipts SET status=? WHERE token=? AND status=?')
          .run(type, key, previous)
      : this.db.prepare('INSERT OR IGNORE INTO receipts VALUES(?,?,?)').run(key, type, this.now())
    if (!result.changes) return false
    this.bus.publish({ type, key })
    return true
  }

  prepare(data: unknown, upload: Uploaded, auth: Paired) {
    const { id, text } = draft.parse(data)
    const room = this.link(id)
    if (!room || !auth.active()) throw gone()
    if (!room.transfer.send)
      throw new AgentError('File uploads are unavailable. Check channel permissions.', 403)
    const metadata = validateAttachment(upload)
    const file = { name: metadata.name, type: metadata.type, bytes: Uint8Array.from(upload.bytes) }
    this.forget(auth.session)
    const preview = {
      id,
      revision: randomUUID(),
      expiresAt: this.now() + 300000,
      file,
      text,
      transfer: room.transfer,
    }
    this.previews.set(auth.session, preview)
    this.change(this.key(auth.session, preview), 'file.requested')
    return {
      ...this.target(room),
      revision: preview.revision,
      expiresAt: preview.expiresAt,
      text,
      file: { ...metadata, sha256: createHash('sha256').update(file.bytes).digest('hex') },
    }
  }

  async decide(data: unknown, auth: Paired): Promise<Delivery> {
    const { id, revision, approve } = decision.parse(data)
    if (this.closing || !auth.active()) throw expired()
    const preview = this.previews.get(auth.session)
    const key = this.key(auth.session, { id, revision })
    if (!preview || preview.id !== id || preview.revision !== revision) {
      const previous = this.db.prepare('SELECT status FROM receipts WHERE token=?').get(key)
      if (previous?.status === 'file.unknown' || previous?.status === 'file.claimed')
        return { status: 'unknown' }
      throw expired()
    }
    if (
      this.db.prepare('SELECT status FROM receipts WHERE token=?').get(key)?.status !==
      'file.requested'
    )
      throw expired()
    if (!approve) {
      this.forget(auth.session)
      return { status: 'denied' }
    }
    const valid = () =>
      !this.closing &&
      auth.active() &&
      this.previews.get(auth.session) === preview &&
      preview.expiresAt > this.now() &&
      this.link(id)?.transfer === preview.transfer &&
      preview.transfer.send
    if (!valid()) throw expired()
    const completion = Promise.withResolvers<Delivery>()
    const run = async (): Promise<Delivery> => {
      if (!valid() || !this.change(key, 'file.claimed', 'file.approved')) {
        this.change(key, 'file.failed', 'file.approved')
        throw expired()
      }
      let status: 'sent' | 'failed' | 'unknown' = 'failed'
      try {
        const room = this.link(id)
        if (room && valid())
          status = await room.transfer.upload(room.destination, preview.file, preview.text, valid)
      } catch {
        status = 'unknown'
      }
      this.change(key, `file.${status}`, 'file.claimed')
      return { status }
    }
    this.pending.set(key, { ...completion, run })
    try {
      if (!this.change(key, 'file.approved', 'file.requested')) throw expired()
      return await completion.promise
    } finally {
      this.pending.delete(key)
      if (this.previews.get(auth.session) === preview) this.previews.delete(auth.session)
    }
  }

  remove(id: string) {
    if (this.closing) return
    for (const [session, preview] of this.previews) if (preview.id === id) this.forget(session)
    this.db.prepare('DELETE FROM rooms WHERE id=?').run(id)
  }

  forget(session: string) {
    const preview = this.previews.get(session)
    if (preview) {
      this.previews.delete(session)
      this.change(this.key(session, preview), 'file.declined', 'file.requested')
    }
  }

  expire(active: (session: string) => boolean) {
    for (const [session, preview] of this.previews)
      if (!active(session) || preview.expiresAt <= this.now()) this.forget(session)
    const limit = this.now() - 30 * 86400000
    this.db.prepare('DELETE FROM rooms WHERE updated<?').run(limit)
    this.db.prepare('DELETE FROM entries WHERE created<?').run(limit)
    this.db.prepare('DELETE FROM receipts WHERE created<?').run(limit)
  }

  async close() {
    if (this.closing) return
    this.closing = true
    for (const session of this.previews.keys()) this.forget(session)
    await Promise.allSettled(this.running)
    this.bus.clear()
    this.db.close()
  }
}
