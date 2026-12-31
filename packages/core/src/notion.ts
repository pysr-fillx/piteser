import { z } from 'zod'

export const notionKind = z.enum(['notion_page', 'notion_item'])
export type NotionKind = z.infer<typeof notionKind>

// Links are built from page IDs. Never persist provider URLs or file objects.
export const notionDetails = z.object({
  title: z.string().min(1),
  database: z.string().optional(),
  dataSource: z.string().optional(),
  truncated: z.boolean().optional(),
})
export type NotionDetails = z.infer<typeof notionDetails>

export const notionTarget = z.object({
  name: z.string().min(1),
  type: z.enum(['page', 'database']),
  checked: z.int().nonnegative(),
  status: z.enum(['ok', 'failed', 'denied']),
})
