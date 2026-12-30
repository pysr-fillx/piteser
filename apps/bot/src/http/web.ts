import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z, ZodError } from 'zod'
import { parseInput, replyStream } from '@piteser/ag-ui'
import { AgentError, type Agent } from '@piteser/agent'
import { historySearch, id, request, SetupError, timelineRequest } from '@piteser/core'
import { consoleRoot, isDomain } from '@piteser/core/operations'
import { ScribeError, type ScribeService } from '@piteser/telegram'
import { Notifications } from '../push.ts'
import { Sessions } from './sessions.ts'
import { AttachmentError } from '@piteser/core/file-check'
import { binary, fileRequest, fileDraft, jsonBody as body } from './files.ts'
import type { ChannelFiles } from '../channels/files.ts'
import { createOperations, type OperationsOptions } from './operations.ts'

type Options = OperationsOptions & {
  port: number
  publicOrigin?: string
  directory?: string
  scribe?: ScribeService
  channelFiles?: ChannelFiles
  refresh?: () => Promise<void>
  subject?: string
}
const media = new Map(
  Object.entries({
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.woff2': 'font/woff2',
    '.svg': 'image/svg+xml',
    '.webmanifest': 'application/manifest+json',
    '.png': 'image/png',
  }),
)

async function asset(res: ServerResponse, path: string, directory: string) {
  const name = path === '/' ? '/index.html' : path
  const mime = media.get(extname(name))
  if (!mime || !/^\/(?:assets\/)?[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(name))
    throw new AgentError('Not found.', 404)
  const contents = await readFile(join(directory, name)).catch(() => {
    throw new AgentError('Not found.', 404)
  })
  res.setHeader('Content-Type', mime)
  if (name.startsWith('/assets/'))
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
  res.end(contents)
}

// Only the named application roots and generated files under assets/ are
// public. Never use a decoded request path or query string as a file name.
function dashboardPage(pathname: string) {
  if (pathname === consoleRoot || pathname === consoleRoot + '/') return 'work'
  if (!pathname.startsWith(consoleRoot + '/')) return
  const page = /^\/([a-z]+)\/?$/.exec(pathname.slice(consoleRoot.length))?.[1]
  if (page && isDomain(page)) return page
}

function json(res: ServerResponse, value: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(value))
}

function startEvents(res: ServerResponse) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  })
  res.flushHeaders()
}

function problem(error: unknown) {
  if (error instanceof AgentError) return error
  if (error instanceof ScribeError || error instanceof AttachmentError)
    return new AgentError(error.message, error.status)
  if (error instanceof ZodError) return new AgentError('Check your input and try again.')
  return new AgentError('The request could not be completed.', 500)
}

// The public origin is the exact HTTPS origin of a user-managed reverse proxy.
// Requiring its Host header prevents accepting arbitrary forwarded origins.
export function webOptions(env: NodeJS.ProcessEnv): Options {
  const port = Number(env.PITESER_WEB_PORT?.trim() || '47197')
  if (!Number.isInteger(port) || port <= 0 || port > 65535)
    throw new SetupError('Check PITESER_WEB_PORT.')
  const options: Options = { port }
  if (env.PITESER_PUBLIC_ORIGIN) {
    const url = URL.parse(env.PITESER_PUBLIC_ORIGIN)
    if (url?.protocol !== 'https:' || url.href !== url.origin + '/')
      throw new SetupError('Set PITESER_PUBLIC_ORIGIN to an HTTPS origin.')
    options.publicOrigin = url.origin
  }
  const subject = env.PITESER_PUSH_SUBJECT?.trim()
  if (subject) {
    const url = URL.parse(subject)
    if (!url || !['https:', 'mailto:'].includes(url.protocol))
      throw new SetupError('Check PITESER_PUSH_SUBJECT.')
    options.subject = subject
  }
  return options
}

export async function listen(agent: Agent, options: Options) {
  const directory =
    options.directory ?? fileURLToPath(new URL('../../../web/dist', import.meta.url))
  await readFile(join(directory, 'index.html')).catch(() => {
    throw new SetupError('Build the PWA with npm run build before starting the web interface.')
  })
  const sessions = new Sessions(agent.store)
  const operations = createOperations(agent, options)
  const notifications = new Notifications(agent.store, options.subject)
  const scribe = typeof options.scribe === 'object' ? options.scribe : undefined
  type StreamKind = 'workspace' | 'scribe' | 'reply'
  const streams = new Map<ServerResponse, { owner: string; kind: StreamKind }>()
  const origins = new Map<string, string>()
  const retain = (res: ServerResponse, owner: string, kind: StreamKind = 'workspace') => {
    streams.set(res, { owner, kind })
    res.once('close', () => streams.delete(res))
  }
  const closeSession = (session: string) => {
    agent.files.forget(session)
    scribe?.forget(session)
    options.channelFiles?.forget(session)
    for (const [stream, { owner }] of streams) if (owner === session) stream.end()
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
      ].join('; '),
    )
    const origin = origins.get(req.headers.host ?? '')
    if (
      !origin ||
      (req.headers.origin && req.headers.origin !== origin) ||
      (req.method !== 'GET' && req.headers.origin !== origin)
    ) {
      throw new AgentError('Unexpected origin.', 403)
    }
    const path = req.url ?? '/'
    const [pathname = ''] = path.split('?', 1)
    const secure = origin.startsWith('https:')
    if (secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000')
      if (req.headers['x-forwarded-proto'] === 'http') {
        if (req.method !== 'GET') throw new AgentError('HTTPS required.', 403)
        res.writeHead(308, { Location: origin + (dashboardPage(pathname) ? path : '/') })
        res.end()
        return
      }
    }
    if (!path.startsWith('/api/')) {
      if (req.method !== 'GET') throw new AgentError('Not found.', 404)
      const page = dashboardPage(pathname)
      if (page) return asset(res, '/', join(directory, 'console', page))
      if (pathname.startsWith(consoleRoot + '/assets/'))
        return asset(res, pathname.slice(consoleRoot.length), join(directory, 'console'))
      return asset(res, path, directory)
    }

    const route = req.method + ' ' + path
    const session = sessions.current(req.headers.cookie, secure)
    if (route === 'GET /api/session') return json(res, { paired: Boolean(session) })
    if (route === 'POST /api/session') {
      const { code } = z.object({ code: z.string().max(60) }).parse(await body(req))
      const cookie = sessions.pair(code, secure)
      if (session) {
        sessions.revoke(session, secure)
        closeSession(session)
      }
      res.setHeader('Set-Cookie', cookie)
      return json(res, { paired: true })
    }
    if (!session) throw new AgentError('Pair this device to continue.', 401)
    if (path.startsWith('/api/operations/')) {
      if (req.method !== 'POST') throw new AgentError('Not found.', 404)
      const site = req.headers['sec-fetch-site']
      if (site && site !== 'same-origin') throw new AgentError('Unexpected origin.', 403)
      const payload = await body(req)
      if (!sessions.active(session)) throw new AgentError('Pair this device again.', 401)
      const result = await operations.request(path.slice('/api/operations/'.length), payload, () =>
        sessions.active(session),
      )
      if (!sessions.active(session)) throw new AgentError('Pair this device again.', 401)
      return json(res, result)
    }
    if (/^\/api\/(attachments|channel-files)(?:[/?]|$)/.test(path)) {
      const site = req.headers['sec-fetch-site']
      if (site && site !== 'same-origin') throw new AgentError('Unexpected origin.', 403)
      return fileRequest(
        route,
        req,
        res,
        agent,
        { session, active: () => sessions.active(session) },
        json,
        options.channelFiles,
      )
    }
    if (/^\/api\/telegram(?:[/?]|$)/.test(path)) {
      const site = req.headers['sec-fetch-site']
      if (site && site !== 'same-origin') throw new AgentError('Unexpected origin.', 403)
      if (!scribe) {
        if (/^GET \/api\/telegram(?:\?|$)/.test(route))
          return json(res, { status: options.scribe ?? 'off', rooms: [], more: false })
        throw new AgentError('Scribe is not connected.', 503)
      }
      if (route === 'GET /api/telegram/events') {
        startEvents(res)
        retain(res, session, 'scribe')
        res.write(': ready\n\n')
        return
      }
      const active = () => sessions.active(session)
      let payload: unknown
      if (route === 'POST /api/telegram/file-draft') {
        const { target, file } = await fileDraft(req)
        payload = { ...target, file }
      } else if (req.method === 'POST') payload = await body(req)
      const result = await scribe.request(route, payload, { session, active })
      if (!active()) throw new AgentError('Pair this device again.', 401)
      if ('bytes' in result && result.bytes)
        return binary(res, { bytes: result.bytes, attachment: result.attachment })
      return json(res, result)
    }
    switch (route) {
      case 'DELETE /api/session':
        res.setHeader('Set-Cookie', sessions.revoke(session, secure))
        closeSession(session)
        return json(res, { paired: false })
      case 'GET /api/state':
        return json(res, agent.snapshot())
      case 'POST /api/timeline': {
        const { before } = timelineRequest.parse(await body(req))
        if (!sessions.active(session)) throw new AgentError('Pair this device again.', 401)
        return json(res, agent.timeline(before))
      }
      case 'GET /api/memory/history':
        return json(res, agent.memoryHistory())
      case 'POST /api/history/search': {
        const query = historySearch.parse(await body(req))
        if (!sessions.active(session)) throw new AgentError('Pair this device again.', 401)
        return json(res, agent.searchHistory(query))
      }
      case 'GET /api/events':
        startEvents(res)
        retain(res, session)
        res.write('event: revision\ndata: ' + agent.store.revision + '\n\n')
        return
      case 'GET /api/notifications':
        return json(res, {
          subscribed: notifications.isSubscribed(session),
          publicKey: notifications.publicKey,
        })
      case 'POST /api/notifications':
        notifications.subscribe(session, await body(req))
        return json(res, { subscribed: true })
      case 'DELETE /api/notifications':
        notifications.unsubscribe(session)
        return json(res, { subscribed: false })
      case 'POST /api/notifications/test':
        return json(res, { accepted: await notifications.test(session) })
      case 'GET /api/notifications/preferences':
        return json(res, notifications.preferences.get(session))
      case 'POST /api/notifications/preferences':
        return json(res, notifications.preferences.set(session, await body(req)))
      case 'POST /api/commands': {
        const { requestId, command } = request.parse(await body(req))
        if (!sessions.active(session)) throw new AgentError('Pair this device again.', 401)
        return json(res, {
          message: await agent.dispatch(requestId, command, 'web', session, () =>
            sessions.active(session),
          ),
        })
      }
      case 'POST /api/agent': {
        const payload = await body(req)
        let input
        try {
          input = parseInput(payload)
        } catch {
          throw new AgentError('Invalid AG-UI run.')
        }
        startEvents(res)
        retain(res, session, 'reply')
        const stream = replyStream(input, (frame) => {
          if (!res.destroyed && !res.writableEnded) res.write(frame)
        })
        // Mobile Safari can suspend a tab at any time. Keep the durable run
        // going until the owner explicitly stops it or the deadline expires.
        try {
          await agent.run(input, 'web', (delta) => stream.delta(delta), undefined, session)
          stream.finish()
        } catch (error) {
          let rejected = false
          try {
            rejected = !agent.hasRun('web', input.runId)
          } catch {
            // If receipt lookup fails, delivery is uncertain. Never suggest a retry.
          }
          stream.error(problem(error).message, rejected ? 'RUN_REJECTED' : undefined)
        }
        res.end()
        return
      }
      default:
        if (route.startsWith('GET /api/discussions/')) {
          const post = agent.readDiscussion(id.parse(path.slice('/api/discussions/'.length)))
          if (post) return json(res, post)
        }
        if (route.startsWith('GET /api/threads/')) {
          const thread = agent.readThread(id.parse(path.slice('/api/threads/'.length)))
          if (thread) return json(res, thread)
        }
        throw new AgentError('Not found.', 404)
    }
  }

  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    void handle(req, res).catch((error) => {
      if (res.headersSent || res.destroyed) {
        res.end()
        return
      }
      const failure = problem(error)
      json(res, { error: failure.message }, failure.status)
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  }).catch(async () => {
    await notifications.close()
    throw new SetupError('Cannot listen on the Piteser web port. Check PITESER_WEB_PORT.')
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new SetupError('No local address.')
  const origin = 'http://127.0.0.1:' + address.port
  for (const url of [origin, 'http://localhost:' + address.port, options.publicOrigin]) {
    if (url) origins.set(new URL(url).host, url)
  }
  function broadcast(frame: string, scope: StreamKind = 'workspace') {
    for (const [stream, { owner, kind }] of streams) {
      if (!sessions.active(owner)) {
        closeSession(owner)
        continue
      }
      if (stream.writableEnded || stream.destroyed || (scope !== kind && !frame.startsWith(':')))
        continue
      if (!stream.write(frame)) stream.end()
    }
  }
  const detach = agent.store.subscribe((notice) => {
    operations.event(notice)
    if (notice.type === 'thread.deleted') options.channelFiles?.remove(notice.id)
    broadcast('event: revision\ndata: ' + notice.revision + '\n\n')
  })
  // If even the retry record cannot be persisted, refresh the in-memory
  // status without inventing a journal revision or broadcasting rule IDs.
  const detachSchedule = agent.onScheduleUnavailable(() => {
    operations.scheduleUnavailable()
    broadcast('event: schedule\ndata: unavailable\n\n')
  })
  const detachScribe = scribe?.subscribe(({ type }) => {
    if (type === 'room.approved' || type === 'room.revoked' || type === 'account.reset')
      broadcast('event: access\ndata: 1\n\n', 'scribe')
    if (type === 'inbox.changed') broadcast('event: activity\ndata: 1\n\n', 'scribe')
  })
  const heartbeat = setInterval(() => {
    sessions.expire()
    scribe?.expire((session) => sessions.active(session))
    options.channelFiles?.expire((session) => sessions.active(session))
    broadcast(': keep-alive\n\n')
  }, 20000)
  const refresh = () =>
    void options
      .refresh?.()
      .then(() => broadcast('event: models\ndata: ready\n\n'))
      .catch(() => {})
  refresh()
  const catalog = setInterval(refresh, 300000)
  return {
    origin,
    async stop() {
      clearInterval(heartbeat)
      clearInterval(catalog)
      detach()
      detachSchedule()
      detachScribe?.()
      const stopped = new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeAllConnections()
      await Promise.all([
        notifications.close(),
        scribe?.close(),
        options.channelFiles?.close(),
        stopped,
      ])
    },
  }
}
