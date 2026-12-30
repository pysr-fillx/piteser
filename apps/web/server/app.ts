import { fileURLToPath } from 'node:url'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { serveStatic } from '@hono/node-server/serve-static'
import { request, scheduled, submission } from '../contract.ts'
import { readEvents } from './read.ts'
import { writeJournal } from './local.ts'
import { providerReader, type StatusCommand } from './providers.ts'

export function messagesApi(
  directory: string,
  sample: Record<string, string> | null = null,
  timersChanged?: () => void,
  runStatus?: StatusCommand,
) {
  const app = new Hono()
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')
    c.header('X-Content-Type-Options', 'nosniff')
    c.header(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    )
    const url = new URL(c.req.url)
    const site = c.req.header('sec-fetch-site')
    if (
      !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      (site && site !== 'same-origin' && site !== 'none') ||
      (c.req.header('origin') && c.req.header('origin') !== url.origin)
    ) {
      return c.text('Local requests only.', 403)
    }
    await next()
  })
  app.use('/api/*', async (c, next) => {
    if (c.req.header('x-piteser') !== 'messages') return c.text('Web app requests only.', 403)
    if (c.req.method !== 'GET' && c.req.header('origin') !== new URL(c.req.url).origin)
      return c.text('Same-origin writes only.', 403)
    await next()
  })
  const providers = providerReader(sample !== null, runStatus)
  app.get('/api/providers', async (c) => c.json(await providers()))
  app.get('/api/:source', (c) => {
    const params = request.safeParse({ ...c.req.query(), source: c.req.param('source') })
    if (!params.success) return c.json({ error: 'Invalid message filters.' }, 400)
    try {
      return c.json(readEvents(directory, params.data, sample))
    } catch {
      return c.json({ error: 'Could not read the event journal.' }, 503)
    }
  })
  app.post('/api/events', bodyLimit({ maxSize: 32768 }), async (c) => {
    if (c.req.header('content-type')?.split(';')[0] !== 'application/json')
      return c.text('Expected JSON.', 415)
    const input = submission.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.text('Invalid local event.', 400)
    const event = input.data
    try {
      writeJournal(directory, (store) => {
        if (event.source === 'manual') store.appendLocal('manual', event.id, event.text)
        else store.schedule(event.id, event.text, event.delaySeconds)
      })
      if (event.source === 'timer') timersChanged?.()
      return c.body(null, 204)
    } catch {
      return c.text('Could not store the event.', 503)
    }
  })
  app.delete('/api/timers/:id', (c) => {
    const id = scheduled.shape.id.safeParse(c.req.param('id'))
    if (!id.success) return c.text('Invalid timer.', 400)
    try {
      writeJournal(directory, (store) => store.cancelTimer(id.data))
      timersChanged?.()
      return c.body(null, 204)
    } catch {
      return c.text('Could not cancel the timer.', 503)
    }
  })
  return app
}

export function messagesApp(
  directory: string,
  sample: Record<string, string> | null = null,
  timersChanged?: () => void,
) {
  const app = messagesApi(directory, sample, timersChanged)
  const root = fileURLToPath(new URL('../dist/', import.meta.url))
  const index = serveStatic({ root, path: 'index.html' })
  if (sample) {
    app.use('/', async (c, next) => {
      if (!new URL(c.req.url).search) return c.redirect('/?source=all')
      await next()
    })
  }
  app.get('/', index)
  app.get('/providers', index)
  app.get('/messages', index)
  app.get('/assets/*', serveStatic({ root }))
  return app
}
