import { fileURLToPath } from 'node:url'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { serveStatic } from '@hono/node-server/serve-static'
import { request, scheduled, submission } from '../contract.ts'
import { addIntake } from './intake.ts'
import { sampleIntake } from './intake-worker.ts'
import { addWork, type WorkReviews } from './work.ts'
import { addOperations } from './operations.ts'
import { readEvents } from './read.ts'
import { writeJournal } from './local.ts'
import { providerReader, type StatusCommand } from './providers.ts'
import type { ScribeService } from '@piteser/telegram/personal'
import type { SlackWorkspace } from '@piteser/slack/archive'
import { addPersonal } from './personal.ts'
import { addSlackPersonal } from './slack-personal.ts'
import type { SlackTranslator } from './slack-translation.ts'
import { deviceCookie, deviceToken, sessionId, type Pairing } from './pairing.ts'

export function messagesApi(
  directory: string,
  sample: Record<string, string> | null = null,
  timersChanged?: () => void,
  runStatus?: StatusCommand,
  pairing?: Pairing,
  personal?: ScribeService,
  reviews?: WorkReviews,
  slackPersonal?: SlackWorkspace,
  translations?: SlackTranslator,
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
    const origin = pairing?.origin ?? url.origin
    if (pairing) {
      // The HTTPS reverse proxy preserves Host and overwrites X-Forwarded-Proto.
      if (url.host !== new URL(origin).host || c.req.header('x-forwarded-proto') !== 'https')
        return c.text('Use the configured HTTPS site.', 403)
      c.header('Strict-Transport-Security', 'max-age=31536000')
    } else if (!['127.0.0.1', 'localhost'].includes(url.hostname)) {
      return c.text('Local requests only.', 403)
    }
    if (
      (site && site !== 'same-origin' && site !== 'none' && c.req.path.startsWith('/api/')) ||
      (c.req.header('origin') && c.req.header('origin') !== origin)
    ) {
      return c.text('Unexpected origin.', 403)
    }
    await next()
  })
  app.use('/api/*', async (c, next) => {
    if (c.req.header('x-piteser') !== 'messages') return c.text('Web app requests only.', 403)
    if (
      c.req.method !== 'GET' &&
      c.req.header('origin') !== (pairing?.origin ?? new URL(c.req.url).origin)
    )
      return c.text('Same-origin writes only.', 403)
    await next()
  })
  app.get('/api/session', (c) =>
    c.json({
      required: !!pairing,
      paired: pairing?.active(deviceToken(c.req.header('cookie'))) ?? false,
    }),
  )
  if (pairing) {
    app.post('/api/session', bodyLimit({ maxSize: 512 }), async (c) => {
      if (c.req.header('content-type') !== 'application/json') return c.body(null, 415)
      const body: unknown = await c.req.json().catch(() => null)
      if (!body || typeof body !== 'object' || !('code' in body) || typeof body.code !== 'string')
        return c.body(null, 400)
      const token = pairing.pair(body.code)
      if (!token) return c.body(null, 401)
      c.header('Set-Cookie', deviceCookie(token))
      return c.json({ paired: true })
    })
    app.delete('/api/session', (c) => {
      const token = deviceToken(c.req.header('cookie'))
      if (token) {
        pairing.revoke(token)
        slackPersonal?.dm?.forget(sessionId(token))
        if (typeof personal === 'object') personal.forget(sessionId(token))
      }
      c.header('Set-Cookie', deviceCookie(''))
      return c.json({ paired: false })
    })
    app.use('/api/*', async (c, next) => {
      if (!pairing.active(deviceToken(c.req.header('cookie'))))
        return c.json({ error: 'Pair this device.' }, 401)
      await next()
    })
  }
  const translator = pairing && !sample ? translations : undefined
  if (pairing) translator?.register(app, pairing)
  addPersonal(app, directory, pairing, sample !== null, personal)
  addSlackPersonal(app, pairing, sample === null ? slackPersonal : undefined, translator)
  const pairedReviews = pairing && !sample ? reviews : undefined
  const intake = sample ? sampleIntake(directory) : pairedReviews?.intake
  addWork(app, directory, sample, pairedReviews)
  addIntake(app, directory, !!sample, !!pairing, intake, pairedReviews)
  addOperations(app, directory, sample !== null, !!pairing)
  const providers = providerReader(sample !== null, runStatus)
  app.get('/api/providers', async (c) => c.json(await providers()))
  app.get('/api/:source', async (c) => {
    const params = request.safeParse({ ...c.req.query(), source: c.req.param('source') })
    if (!params.success) return c.json({ error: 'Invalid message filters.' }, 400)
    try {
      const data = readEvents(directory, params.data, sample)
      if (
        translator &&
        data.messages.some((m) => m.source === 'slack') &&
        (params.data.group !== 'conversation' || params.data.room)
      ) {
        const token = deviceToken(c.req.header('cookie'))
        data.messages = await Promise.all(
          data.messages.map(async (m) => (m.source === 'slack' ? translator.offer(m, token) : m)),
        )
        if (!pairing?.active(token)) return c.body(null, 401)
      }
      return c.json(data)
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
        if (event.source === 'manual')
          store.appendLocal('manual', event.id, event.text, undefined, !!pairing || !!sample)
        else store.schedule(event.id, event.text, event.delaySeconds, !!pairing || !!sample)
      })
      if (event.source === 'timer') timersChanged?.()
      else if (sample) await intake?.refresh()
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
  pairing?: Pairing,
  personal?: ScribeService,
  reviews?: WorkReviews,
  slackPersonal?: SlackWorkspace,
  translations?: SlackTranslator,
) {
  const app = messagesApi(
    directory,
    sample,
    timersChanged,
    undefined,
    pairing,
    personal,
    reviews,
    slackPersonal,
    translations,
  )
  const root = fileURLToPath(new URL('../dist/', import.meta.url))
  const index = serveStatic({ root, path: 'index.html' })
  if (sample) {
    app.use('/', async (c, next) => {
      if (!new URL(c.req.url).search) return c.redirect('/?source=all')
      await next()
    })
  }
  app.get('/', index)
  app.get('/work', index)
  app.get('/providers', index)
  app.get('/telegram-personal', index)
  app.get('/operations', index)
  app.get('/messages', index)
  if (pairing) app.get('/sw.js', serveStatic({ root, path: 'sw.js' }))
  app.get('/assets/*', serveStatic({ root }))
  return app
}
