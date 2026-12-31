import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { slackRead, slackArchiveQuery, SlackReadError } from '@piteser/slack/personal'
import type { SlackWorkspace } from '@piteser/slack/archive'
import { deviceToken, type Pairing } from './pairing.ts'
import type { SlackTranslator } from './slack-translation.ts'

const base = '/api/slack-personal'
const input = z.strictObject({ account: z.string(), query: slackRead })
const archiveInput = z.discriminatedUnion('action', [
  z.strictObject({ account: z.string(), action: z.enum(['start', 'pause', 'resume', 'clear']) }),
  slackArchiveQuery.extend({ account: z.string(), action: z.literal('search') }),
])

// The browser never gets the OAuth token or a general Slack API proxy.
// IDs and cursors stay out of request URLs and access logs.
export function addSlackPersonal(
  app: Hono,
  pairing?: Pairing,
  client?: SlackWorkspace,
  translator?: SlackTranslator,
) {
  app.get(base + '/status', (c) => {
    if (!pairing || !client) return c.json({ status: pairing ? 'off' : 'unpaired' })
    return c.json({
      status: 'ready',
      account: client.account,
      ...(client.archive && { archive: client.archive.status() }),
    })
  })
  app.post(base + '/archive', bodyLimit({ maxSize: 8192 }), async (c) => {
    if (!pairing || !client?.archive) return c.body(null, 403)
    if (c.req.header('content-type') !== 'application/json') return c.body(null, 415)
    const body = archiveInput.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.body(null, 400)
    if (body.data.account !== client.account.id) return c.body(null, 409)
    const token = deviceToken(c.req.header('cookie'))
    if (!pairing.active(token)) return c.body(null, 401)
    try {
      if (body.data.action === 'search') {
        if (body.data.thread && !body.data.channel) return c.body(null, 400)
        const page = client.archive.search(body.data)
        if (translator)
          page.items = await Promise.all(
            page.items.map(async ({ room, message }) => ({
              room,
              message: await translator.offer(message, token),
            })),
          )
        if (!pairing.active(token)) return c.body(null, 401)
        return c.json(page)
      }
      return c.json(client.archive.control(body.data.action))
    } catch (error) {
      return c.json(
        {
          error: error instanceof SlackReadError ? error.message : 'Saved history is unavailable.',
        },
        503,
      )
    }
  })
  app.post(base, bodyLimit({ maxSize: 8192 }), async (c) => {
    if (!pairing || !client) return c.body(null, 403)
    if (c.req.header('content-type') !== 'application/json') return c.body(null, 415)
    const body = input.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.body(null, 400)
    if (body.data.account !== client.account.id) return c.body(null, 409)
    const token = deviceToken(c.req.header('cookie'))
    const { query } = body.data
    try {
      if (query.read === 'messages') {
        const page = await client.messages(query)
        if (translator)
          page.items = await Promise.all(page.items.map((m) => translator.offer(m, token)))
        if (!pairing.active(token)) return c.body(null, 401)
        return c.json(page)
      }
      const page =
        query.read === 'rooms'
          ? await client.rooms(query.cursor)
          : await client.people(query.cursor)
      if (!pairing.active(token)) return c.body(null, 401)
      return c.json(page)
    } catch (error) {
      if (error instanceof SlackReadError) {
        if (error.retryAfter) c.header('Retry-After', String(error.retryAfter))
        return c.json({ error: error.message }, error.retryAfter ? 429 : 503)
      }
      return c.json({ error: 'Slack Personal is unavailable.' }, 503)
    }
  })
}
