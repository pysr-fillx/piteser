import timers from 'node:timers/promises'
import { z } from 'zod'
import { SetupError, type Checkpoints, type Connector, type Ingest } from '@piteser/core'
import { notionTarget } from '@piteser/core/notion'
import { client, NotionError, plain, type NotionSettings, type Page } from './client.ts'
import { receipt, type Collection } from './content.ts'

export { readNotionSettings, type NotionSettings } from './client.ts'

export async function checkNotion(settings: NotionSettings, fetchImpl = globalThis.fetch) {
  const api = client(settings.token, fetchImpl, new AbortController().signal)
  try {
    await api.identity()
    for (const id of settings.pages) {
      const page = await api.page(id)
      if (page.in_trash || page.is_archived) throw new Error('Unavailable Notion page.')
    }
    for (const id of settings.databases) await api.database(id)
  } catch {
    throw new SetupError(
      'Check PITESER_NOTION_TOKEN, Read content access and the selected Notion pages and databases.',
    )
  }
}

const interval = 120_000
type Options = { fetchImpl?: typeof fetch; report?: (message: string) => void }
export function createNotionConnector(
  settings: NotionSettings,
  { fetchImpl = globalThis.fetch, report = console.error }: Options = {},
): Connector {
  const controller = new AbortController()
  const { signal } = controller
  const api = client(settings.token, fetchImpl, signal)
  let polling: Promise<void> | undefined
  const targets = [
    ...settings.pages.map((id) => ({ id, type: 'page' as const })),
    ...settings.databases.map((id) => ({ id, type: 'database' as const })),
  ]

  async function sync(account: string, ingest: Ingest, checkpoints: Checkpoints) {
    function unchanged(page: Pick<Page, 'id' | 'last_edited_time'>) {
      return checkpoints.read(account, page.id, 'version') === page.last_edited_time
    }
    async function capture(page: Page, collection?: Collection) {
      const started = Date.now()
      const event = await receipt(api, account, page, collection)
      signal.throwIfAborted()
      ingest(event)
      // Recheck a fresh edit once its minute has passed. Two edits can have
      // the same Notion timestamp, so the journal key includes the text too.
      if (started - Date.parse(page.last_edited_time) >= 60_000)
        checkpoints.write(account, page.id, 'version', page.last_edited_time)
      return event.notion!.title
    }

    async function syncRows(sourceId: string, collection: Collection) {
      const { id } = collection
      const started = Date.now()
      const saved = checkpoints.read(account, id, sourceId)
      const since = saved === undefined ? 0 : z.int().nonnegative().parse(saved)
      const selected = (page: Pick<Page, 'parent' | 'in_trash' | 'is_archived'>) =>
        !page.in_trash &&
        !page.is_archived &&
        page.parent.type === 'data_source_id' &&
        page.parent.data_source_id === sourceId &&
        page.parent.database_id === id

      let unavailable: NotionError | undefined
      for await (const row of api.rows(sourceId, since)) {
        signal.throwIfAborted()
        if (!selected(row)) {
          ingest('ignored')
          continue
        }
        if (unchanged(row)) continue
        // Lists return titles only. Recheck membership before reading
        // the body in case the row moved while the query was in flight.
        try {
          const page = await api.page(row.id)
          if (selected(page)) await capture(page, collection)
          else ingest('ignored')
        } catch (error) {
          // One inaccessible page must not block readable siblings. Keep
          // the window open to retry it, skipping already saved versions.
          if (!(error instanceof NotionError) || (error.status !== 403 && error.status !== 404))
            throw error
          unavailable = error
        }
      }
      signal.throwIfAborted()
      if (unavailable) throw unavailable
      checkpoints.write(account, id, sourceId, Math.max(0, started - interval))
    }

    function failure(error: unknown, label: string) {
      signal.throwIfAborted()
      if (error instanceof z.ZodError) ingest('invalid')
      const status = error instanceof NotionError ? error.status : undefined
      report(
        'Notion ' +
          label +
          ' sync failed' +
          (status ? ' (HTTP ' + status + ')' : '') +
          '. Retrying from the last checkpoint.',
      )
      return status === 401 || status === 403 || status === 404 ? 'denied' : 'failed'
    }

    for (const [index, { id, type }] of targets.entries()) {
      signal.throwIfAborted()
      const previous = notionTarget.safeParse(checkpoints.read(account, id, 'target')).data
      let name = previous?.name ?? 'Notion ' + type + ' ' + (index + 1)
      let status: z.infer<typeof notionTarget>['status'] = 'ok'
      const label = type + ' ' + (index + 1)
      try {
        if (type === 'page') {
          const page = await api.page(id)
          if (page.in_trash || page.is_archived) ingest('ignored')
          else if (!unchanged(page) || !previous) name = await capture(page)
        } else {
          const db = await api.database(id)
          name = plain(db.title).trim().slice(0, 1024) || 'Untitled database'
          for (const source of db.data_sources) {
            try {
              await syncRows(source.id, { id, name, dataSource: source.name })
            } catch (error) {
              status = failure(error, label + ' data source')
            }
          }
        }
      } catch (error) {
        status = failure(error, label)
      }
      signal.throwIfAborted()
      checkpoints.write(account, id, 'target', { name, type, status, checked: Date.now() })
    }
  }

  async function poll(ingest: Ingest, checkpoints: Checkpoints) {
    let account: string | undefined
    while (!signal.aborted) {
      try {
        account ??= await api.identity()
        await sync(account, ingest, checkpoints)
      } catch {
        if (!signal.aborted) report('Notion sync failed. Check the connection and journal.')
      }
      await timers.setTimeout(interval, undefined, { signal }).catch(() => {})
    }
  }

  return {
    source: 'notion',
    async start(ingest, checkpoints) {
      polling ??= poll(ingest, checkpoints)
    },
    async stop() {
      controller.abort()
      await polling
    },
  }
}
