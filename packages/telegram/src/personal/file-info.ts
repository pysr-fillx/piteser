import { attachmentLimits, type Attachment, type AttachmentType } from './attachments.ts'

type Description = Attachment
type Named = { name: string; type: string }

export class AttachmentError extends Error {
  readonly status: 400 | 413 | 415
  constructor(message: string, status: AttachmentError['status'] = 400) {
    super(message)
    this.status = status
  }
}

const extensions = new Map<string, AttachmentType>([
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['png', 'image/png'],
  ['webp', 'image/webp'],
  ['txt', 'text/plain'],
  ['md', 'text/markdown'],
  ['markdown', 'text/markdown'],
  ['csv', 'text/csv'],
  ['pdf', 'application/pdf'],
])

// Metadata can come from a browser or either messaging provider. A MIME
// declaration alone never makes an upload safe to display.
export function normalizeAttachment(input: Named & { size: number }): Description {
  const name = input.name.normalize('NFC')
  if (
    !name.isWellFormed() ||
    name.length > 150 ||
    name !== name.trim() ||
    name.startsWith('.') ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>:"/\\|?*]/u.test(name)
  )
    throw new AttachmentError('Choose a simple file name up to 150 characters.')
  const type = extensions.get(/\.([a-z]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '')
  const mime = input.type.trim().toLowerCase()
  if (
    !type ||
    (mime &&
      mime !== 'application/octet-stream' &&
      mime !== type &&
      !(mime === 'text/plain' && type.startsWith('text/')))
  )
    throw new AttachmentError(
      'Use a matching JPEG, PNG, WebP, PDF, plain text, Markdown or CSV file.',
      415,
    )
  const size = input.size
  if (!Number.isSafeInteger(size) || size <= 0) throw new AttachmentError('Choose a nonempty file.')
  if (size > attachmentLimits.bytes || (type.startsWith('text/') && size > attachmentLimits.text))
    throw new AttachmentError('Choose a file up to 8 MiB, or 128 KiB for text.', 413)
  return { name, type, size }
}
