import { createHash } from 'node:crypto'
import { z } from 'zod'
import { displayName, type InboundEvent } from '@piteser/core'
import { id, plain, type Client, type Page } from './client.ts'

const option = z.object({ name: z.string() })
const date = z.object({ start: z.string(), end: z.string().nullish() })
function propertyValue(property: Page['properties'][string]) {
  const value = property[property.type]
  if (value == null) return
  switch (property.type) {
    case 'rich_text':
      return plain(value)
    case 'status':
    case 'select':
      return option.parse(value).name
    case 'multi_select':
      return z
        .array(option)
        .parse(value)
        .map((item) => item.name)
        .join(', ')
    case 'date': {
      const { start, end } = date.parse(value)
      return end ? start + ' – ' + end : start
    }
    case 'checkbox':
      return z.boolean().parse(value) ? 'Yes' : 'No'
    case 'number':
      return String(z.number().parse(value))
  }
}

const block = z.looseObject({
  object: z.literal('block'),
  id,
  type: z.string(),
  has_children: z.boolean(),
  in_trash: z.boolean(),
})
// Traverse ordinary text containers only. A child page, linked database or
// synced copy can point outside the configured selection.
const containers = new Set([
  'column_list',
  'column',
  'table',
  'toggle',
  'callout',
  'quote',
  'paragraph',
  'heading_1',
  'heading_2',
  'heading_3',
  'bulleted_list_item',
  'numbered_list_item',
  'to_do',
])
function blockLine(item: z.infer<typeof block>) {
  const type = item.type
  if (!containers.has(type) && !['code', 'table_row', 'equation'].includes(type)) return
  const data = z.record(z.string(), z.unknown()).parse(item[type])
  if (type === 'table_row') return z.array(z.unknown()).parse(data.cells).map(plain).join(' | ')
  if (type === 'equation') return z.string().parse(data.expression)
  if (type === 'table' || type === 'column' || type === 'column_list') return
  const text = plain(data.rich_text)
  if (type === 'to_do') return (data.checked ? '☑ ' : '☐ ') + text
  if (type === 'bulleted_list_item' || type === 'numbered_list_item') return '• ' + text
  return text
}

export type Collection = { id: string; name: string; dataSource: string }
export async function receipt(
  api: Client,
  accountId: string,
  page: Page,
  collection?: Collection,
): Promise<InboundEvent> {
  const properties = Object.entries(page.properties)
  const titleField = properties.find(([, field]) => field.type === 'title')
  if (!titleField) throw new Error('Missing Notion title property.')
  const title = plain(titleField[1].title).trim().replace(/\s+/g, ' ').slice(0, 1024) || 'Untitled'
  let text = title
  let truncated = false
  const maxLength = 65_536
  function add(line: string) {
    const next = text + '\n' + line
    text = next.slice(0, maxLength)
    if (next.length > maxLength) truncated = true
  }
  for (const [name, field] of properties.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const value = propertyValue(field)
    if (value) add(name + ': ' + value)
    if (truncated) break
  }

  let requests = 0
  async function visit(parent: string, depth: number) {
    for await (const batch of api.children(parent)) {
      requests++
      for (const raw of batch.results) {
        const item = block.parse(raw)
        if (item.in_trash) continue
        const line = blockLine(item)
        if (line) add('  '.repeat(depth) + line)
        if (truncated) return
        if (item.has_children && containers.has(item.type)) {
          if (requests >= 64 || depth >= 16) {
            truncated = true
            return
          }
          await visit(item.id, depth + 1)
          if (truncated) return
        }
      }
      if (requests >= 64 && batch.has_more) {
        truncated = true
        return
      }
    }
  }
  if (!truncated) await visit(page.id, 0)

  const editor = page.last_edited_by
  const occurredAt = Date.parse(page.last_edited_time)
  const digest = createHash('sha256').update(text).digest('hex')
  return {
    source: 'notion',
    kind: collection ? 'notion_item' : 'notion_page',
    accountId,
    channelId: collection?.id ?? page.id,
    threadId: page.id,
    messageId: page.id,
    eventId: [page.id, occurredAt, digest].join(':'),
    senderId: editor.id,
    senderKind: editor.type === 'bot' ? 'bot' : 'human',
    senderLabel: displayName(editor.name ?? undefined) || 'Notion',
    occurredAt,
    text,
    notion: {
      title,
      ...(collection && { database: collection.name, dataSource: collection.dataSource }),
      truncated,
    },
    attachments: [],
  }
}
