import {
  attachment,
  attachmentLimits,
  normalizeAttachment,
  type Attachment,
  type AttachmentType,
} from '@piteser/core'
import { z } from 'zod'
import { setPaired } from './api.ts'

export const fileInfo = attachment.omit({ id: true })
export const reviewedFile = fileInfo.extend({ sha256: z.string().regex(/^[0-9a-f]{64}$/) })
export type FileInfo = z.infer<typeof fileInfo>
export type ReviewedFile = z.infer<typeof reviewedFile>

export const formats: Record<AttachmentType, string> = {
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/webp': 'WebP',
  'application/pdf': 'PDF',
  'text/plain': 'TXT',
  'text/markdown': 'Markdown',
  'text/csv': 'CSV',
}
export function sizeLabel(size: number) {
  if (size < 1024) return size + ' B'
  if (size < 1024 ** 2) return (size / 1024).toFixed(1) + ' KiB'
  return (size / 1024 ** 2).toFixed(1) + ' MiB'
}

export function checkFiles(files: File[], allowed: readonly AttachmentType[], limit: number) {
  if (files.length > limit)
    throw new Error(
      limit === 1 ? 'Choose one file at a time.' : 'Attach up to ' + limit + ' files at a time.',
    )
  if (files.reduce((total, file) => total + file.size, 0) > attachmentLimits.total)
    throw new Error('Choose files totaling up to 16 MiB.')
  return files.map((file) => {
    if (/\.hei[cf]$/i.test(file.name) || /^image\/hei[cf]/i.test(file.type)) {
      throw new Error(
        'HEIC and HEIF photos need a JPEG or PNG copy. Export a copy in one of those formats, then choose it from Files.',
      )
    }
    const { name, type } = normalizeAttachment(file)
    if (!allowed.includes(type))
      throw new Error('This model cannot read ' + formats[type] + '. Choose another model or file.')
    // Keep bytes identical, even when iOS supplies a blank or generic MIME.
    return name === file.name && type === file.type
      ? file
      : new File([file], name, { type, lastModified: file.lastModified })
  })
}

export function sameFile(file: File, item: FileInfo) {
  return file.name === item.name && file.size === item.size && file.type === item.type
}
export async function matchesReview(file: File | undefined, item: ReviewedFile | undefined) {
  if (!file || !item) return !file && !item
  if (!sameFile(file, item)) return false
  const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return (
    Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('') ===
    item.sha256
  )
}
export function privateForm(file: File, target: object) {
  const form = new FormData()
  form.set('target', JSON.stringify(target))
  form.set('file', file)
  return form
}

export async function readFile(response: Response, file: FileInfo, signal: AbortSignal) {
  if (response.status === 401) setPaired(false)
  if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== file.type)
    throw new Error('File unavailable. Check access and try again.')
  const blob = await response.blob()
  if (blob.size !== file.size) throw new Error('The file size changed. Refresh before downloading.')
  signal.throwIfAborted()
  return new File([blob], file.name, { type: file.type })
}

export function saveFile(file: File) {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// Only workspace chat and Board can use this store. Private messaging uploads
// go directly to their review endpoints and never enter the workspace.
export async function discardUploads(files: Attachment[]) {
  await Promise.allSettled(
    files.map((file) =>
      fetch('/api/attachments/' + file.id, {
        method: 'DELETE',
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
      }),
    ),
  )
}
export async function uploadFiles(files: File[], signal: AbortSignal) {
  const staged: Attachment[] = []
  try {
    for (const file of files) {
      const result = await fetch('/api/attachments', {
        method: 'POST',
        headers: { 'Content-Type': file.type, 'X-File-Name': encodeURIComponent(file.name) },
        body: file,
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
      })
      if (result.status === 401) setPaired(false)
      if (!result.ok) throw new Error()
      const uploaded = attachment.parse(await result.json())
      staged.push(uploaded)
      if (!sameFile(file, uploaded)) throw new Error()
    }
    signal.throwIfAborted()
    return staged
  } catch {
    void discardUploads(staged)
    throw new Error(
      'Upload failed. Check the file format and connection. Your selection is still here.',
    )
  }
}
