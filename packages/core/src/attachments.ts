import { z } from 'zod'

export const attachmentLimits = {
  count: 4,
  bytes: 8 * 1024 ** 2,
  total: 16 * 1024 ** 2,
  text: 128 * 1024,
} as const
export const attachmentTypes = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/pdf',
] as const
export const attachmentType = z.enum(attachmentTypes)
export const attachment = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(150),
  type: attachmentType,
  size: z.int().positive().max(attachmentLimits.bytes),
})
export const attachmentIds = z
  .array(attachment.shape.id)
  .min(1)
  .max(attachmentLimits.count)
  .refine((ids) => new Set(ids).size === ids.length, 'Choose each file only once.')
export const attachments = z.array(attachment).min(1).max(attachmentLimits.count)

export type Attachment = z.infer<typeof attachment>
export type AttachmentType = z.infer<typeof attachmentType>
export type AttachmentContent = { attachment: Attachment; bytes: Uint8Array }
