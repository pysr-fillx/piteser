import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  AttachmentError,
  attachment,
  attachmentLimits,
  type Attachment,
  type AttachmentContent,
  type ProviderInfo,
  type Source,
} from '@piteser/core'
import { validateAttachment } from '@piteser/core/file-check'

const retention = 60 * 60 * 1000
const capacity = 512 * 1024 ** 2
const pendingQuota = 64 * 1024 ** 2
const totalFiles = 10_000
const pendingFiles = 128
type Upload = { name: string; type: string; bytes: Uint8Array }
type Destination = 'thread' | 'discussion'
export type FileClaim = { owner: string; attachments: Attachment[] }

function notFound(): never {
  throw new AttachmentError('File not found or expired. Attach it again.', 404)
}

export function checkSupport(provider: ProviderInfo, model: string, files?: Attachment[]) {
  const supported = provider.attachmentTypes?.[model]
  if (files?.some((item) => !supported?.includes(item.type)))
    throw new AttachmentError('Choose a model that supports all selected files.', 422)
}

// Keep staged uploads private to one paired session. Once a message is
// committed, access follows the owning workspace conversation or discussion.
export class Files {
  private readonly db: DatabaseSync
  private readonly timer: NodeJS.Timeout
  constructor(db: DatabaseSync) {
    this.db = db
    db.exec(`
      CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL,
        size INTEGER NOT NULL CHECK(size=length(bytes)), bytes BLOB NOT NULL,
        owner TEXT, expires INTEGER, kind TEXT, entity TEXT,
        CHECK((owner IS NOT NULL AND expires IS NOT NULL AND kind IS NULL AND entity IS NULL)
           OR (owner IS NULL AND expires IS NULL AND kind IS NOT NULL AND entity IS NOT NULL))
      ) STRICT;
      CREATE INDEX IF NOT EXISTS files_by_entity ON files(kind,entity);
      CREATE INDEX IF NOT EXISTS files_by_expiry ON files(expires) WHERE expires IS NOT NULL;
    `)
    this.expire()
    this.timer = setInterval(
      () => {
        try {
          this.expire()
        } catch {
          // A concurrent maintenance operation can hold the database lock.
          // Reads still enforce expiry. The next sweep or upload retries cleanup.
        }
      },
      10 * 60 * 1000,
    ).unref()
  }

  private expire() {
    this.db.prepare('DELETE FROM files WHERE expires <= ?').run(Date.now())
  }

  close() {
    clearInterval(this.timer)
  }

  upload(input: Upload, source: Source, owner: string): Attachment {
    if (source !== 'web' || !owner) throw new AttachmentError('Pair this device first.', 403)
    const file = { ...validateAttachment(input), id: randomUUID() }
    this.expire()
    const { changes } = this.db
      .prepare(`
      INSERT INTO files (id,name,type,size,bytes,owner,expires)
      SELECT ?,?,?,?,?,?,?
      WHERE (SELECT count(*) < ? AND coalesce(sum(size),0) <= ? FROM files)
        AND (SELECT count(*) < ? AND coalesce(sum(size),0) <= ? FROM files WHERE owner IS NOT NULL)
    `)
      .run(
        file.id,
        file.name,
        file.type,
        file.size,
        input.bytes,
        owner,
        Date.now() + retention,
        totalFiles,
        capacity - file.size,
        pendingFiles,
        pendingQuota - file.size,
      )
    if (!changes)
      throw new AttachmentError('File storage is full. Remove unused files and try again.', 413)
    return file
  }

  read(
    id: string,
    owner: string,
    canRead?: (kind: Destination, id: string) => boolean,
  ): AttachmentContent {
    if (!owner) return notFound()
    const row = this.db
      .prepare(`
      SELECT id,name,type,size,bytes,kind,entity FROM files
      WHERE id=? AND (kind IS NOT NULL OR (owner=? AND expires>?))
    `)
      .get(id, owner, Date.now())
    if (!(row?.bytes instanceof Uint8Array)) return notFound()
    if (
      canRead &&
      (row.kind === 'thread' || row.kind === 'discussion') &&
      !canRead(row.kind, String(row.entity))
    )
      return notFound()
    return { attachment: attachment.parse(row), bytes: row.bytes }
  }

  remove(id: string, owner: string) {
    if (
      !owner ||
      !this.db.prepare('DELETE FROM files WHERE id=? AND owner=?').run(id, owner).changes
    )
      notFound()
  }

  prepare(ids?: string[], owner?: string): FileClaim | undefined {
    if (!ids) return
    if (!owner) throw new AttachmentError('Use your paired app to attach files.', 403)
    const statement = this.db.prepare(
      'SELECT id,name,type,size FROM files WHERE id=? AND owner=? AND expires>?',
    )
    const attachments = ids.map((id) => {
      const row = statement.get(id, owner, Date.now())
      if (!row) return notFound()
      return attachment.parse(row)
    })
    if (attachments.reduce((total, file) => total + file.size, 0) > attachmentLimits.total)
      throw new AttachmentError('Choose up to 16 MiB of files per message.', 413)
    return { owner, attachments }
  }

  // Called inside the same SQLite transaction as the owning projection.
  claim({ owner, attachments }: FileClaim, kind: Destination, entity: string) {
    const update = this.db.prepare(`
      UPDATE files SET owner=NULL,expires=NULL,kind=?,entity=? WHERE id=? AND owner=? AND expires>?
    `)
    for (const file of attachments) {
      if (!update.run(kind, entity, file.id, owner, Date.now()).changes) notFound()
    }
  }

  forget(owner: string) {
    this.db.prepare('DELETE FROM files WHERE owner=?').run(owner)
  }

  deleteEntity(kind: Destination, entity: string) {
    this.db.prepare('DELETE FROM files WHERE kind=? AND entity=?').run(kind, entity)
  }

  forModel(files: Attachment[], kind: Destination, entity: string): AttachmentContent[] {
    const select = this.db.prepare('SELECT bytes FROM files WHERE id=? AND kind=? AND entity=?')
    return files.map((file) => {
      const bytes = select.get(file.id, kind, entity)?.bytes
      if (!(bytes instanceof Uint8Array)) return notFound()
      return { attachment: file, bytes }
    })
  }
}
