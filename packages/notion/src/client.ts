import timers from 'node:timers/promises'
import { z } from 'zod'
import { SetupError } from '@piteser/core'
import { deadlineSignal } from '@piteser/core/deadlines'

export type NotionSettings = Readonly<{
  token: string
  pages: readonly string[]
  databases: readonly string[]
}>

export const id = z.guid().toLowerCase()

export function readNotionSettings(env: NodeJS.ProcessEnv): NotionSettings | undefined {
  function ids(key: string) {
    if (!env[key]?.trim()) return []
    const values = env[key].split(',').map((item) => {
      const value = item
        .trim()
        .replace(
          /^([a-f\d]{8})([a-f\d]{4})([a-f\d]{4})([a-f\d]{4})([a-f\d]{12})$/i,
          '$1-$2-$3-$4-$5',
        )
      const parsed = id.safeParse(value)
      if (!parsed.success) throw new SetupError('Set ' + key + ' to comma-separated Notion IDs.')
      return parsed.data
    })
    return [...new Set(values)]
  }

  const pages = ids('PITESER_NOTION_PAGES')
  const databases = ids('PITESER_NOTION_DATABASES')
  const token = env.PITESER_NOTION_TOKEN?.trim()
  if (!pages.length && !databases.length) {
    if (!token) return
    throw new SetupError('Set PITESER_NOTION_PAGES or PITESER_NOTION_DATABASES.')
  }
  if (!token || !/^[\w.-]+$/.test(token))
    throw new SetupError('Check PITESER_NOTION_TOKEN in .env.')
  return { token, pages, databases }
}

const bot = z.object({ object: z.literal('user'), type: z.literal('bot'), id })
const richText = z.array(z.object({ plain_text: z.string() }))
export const plain = (value: unknown) =>
  richText
    .parse(value)
    .map((part) => part.plain_text)
    .join('')
const database = z.object({
  object: z.literal('database'),
  id,
  in_trash: z.boolean(),
  title: richText,
  data_sources: z.array(z.object({ id, name: z.string() })).min(1),
})
const parent = z.object({
  type: z.string(),
  data_source_id: id.optional(),
  database_id: id.optional(),
})
const version = z.object({
  object: z.literal('page'),
  id,
  parent,
  in_trash: z.boolean(),
  is_archived: z.boolean().optional(),
  last_edited_time: z.iso.datetime({ offset: true }),
})
const page = version.extend({
  properties: z.record(z.string(), z.looseObject({ type: z.string() })),
  last_edited_by: z.object({ id, name: z.string().nullish(), type: z.string().optional() }),
})
export type Page = z.infer<typeof page>
const list = z.object({
  object: z.literal('list'),
  results: z.array(z.unknown()),
  has_more: z.boolean(),
  next_cursor: z.string().min(1).nullable(),
  request_status: z.object({ type: z.enum(['complete', 'incomplete']) }).optional(),
})

export class NotionError extends Error {
  readonly status: number
  constructor(status: number) {
    super('Notion request failed.')
    this.status = status
  }
}

export function client(token: string, fetchImpl: typeof fetch, signal: AbortSignal) {
  // One sequential queue for every target, including the delay from a rate limit.
  let resumeAt = 0
  async function request(path: string, query?: object): Promise<unknown> {
    signal.throwIfAborted()
    const delay = resumeAt - Date.now()
    if (delay > 0) await timers.setTimeout(delay, undefined, { signal })
    resumeAt = Date.now() + 350
    const response = await fetchImpl('https://api.notion.com/v1/' + path, {
      method: query ? 'POST' : 'GET',
      headers: {
        authorization: 'Bearer ' + token,
        'notion-version': '2026-12-01',
        'content-type': 'application/json',
      },
      ...(query && { body: JSON.stringify(query) }),
      signal: AbortSignal.any([signal, deadlineSignal(15_000)]),
      redirect: 'error',
    })
    if (!response.ok) {
      const retry = Number(response.headers.get('retry-after'))
      if (Number.isFinite(retry) && retry > 0) resumeAt = Date.now() + Math.min(retry, 86400) * 1000
      else if (response.status === 429 || response.status === 529) resumeAt = Date.now() + 60_000
      await response.body?.cancel()
      throw new NotionError(response.status)
    }
    return response.json()
  }

  async function* batches(path: string, query?: object) {
    let cursor: string | undefined
    const seen = new Set<string>()
    do {
      const params = { page_size: 100, ...(cursor && { start_cursor: cursor }) }
      const result = query
        ? await request(path, { ...query, ...params })
        : await request(path + '?' + new URLSearchParams({ ...params, page_size: '100' }))
      const batch = list.parse(result)
      yield batch
      if (!batch.has_more) return
      if (!batch.next_cursor || seen.has(batch.next_cursor))
        throw new Error('Incomplete Notion pagination.')
      cursor = batch.next_cursor
      seen.add(cursor)
    } while (cursor)
  }

  return {
    async identity() {
      return bot.parse(await request('users/me')).id
    },
    async page(pageId: string) {
      const result = page.parse(await request('pages/' + id.parse(pageId)))
      if (result.id !== pageId) throw new Error('Unexpected Notion page.')
      return result
    },
    async database(databaseId: string) {
      const result = database.parse(await request('databases/' + id.parse(databaseId)))
      if (result.id !== databaseId || result.in_trash)
        throw new Error('Unavailable Notion database.')
      return result
    },
    children(blockId: string) {
      return batches('blocks/' + id.parse(blockId) + '/children')
    },
    async *rows(sourceId: string, since: number) {
      // A single query can be capped at 10,000 rows. Resume inclusively at
      // the last edit time so rows tied on that timestamp are never skipped.
      for (;;) {
        let last = since
        let capped = false
        const query = {
          result_type: 'page',
          sorts: [{ timestamp: 'last_edited_time', direction: 'ascending' }],
          ...(since && {
            filter: {
              timestamp: 'last_edited_time',
              last_edited_time: { on_or_after: new Date(since).toISOString() },
            },
          }),
        }
        for await (const batch of batches('data_sources/' + id.parse(sourceId) + '/query', query)) {
          if (batch.request_status?.type === 'incomplete') capped = true
          for (const item of batch.results) {
            const row = version.parse(item)
            last = Date.parse(row.last_edited_time)
            yield row
          }
        }
        if (!capped) return
        if (last <= since) throw new Error('Notion query limit reached.')
        since = last
      }
    },
  }
}

export type Client = ReturnType<typeof client>
