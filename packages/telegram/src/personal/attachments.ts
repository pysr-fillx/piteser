export const attachmentLimits = { bytes: 8 * 1024 ** 2, text: 128 * 1024 }
export type AttachmentType =
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'
  | 'text/plain'
  | 'text/markdown'
  | 'text/csv'
  | 'application/pdf'
export type Attachment = { name: string; type: AttachmentType; size: number }
