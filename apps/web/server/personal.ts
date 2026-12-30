import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import {
  AttachmentError,
  ScribeError,
  attachmentLimits,
  type ScribeService,
} from '@piteser/telegram/personal'
import { deviceToken, sessionId, type Pairing } from './pairing.ts'
import { writeJournal } from './local.ts'
import { personalAgent, sampleAgent } from './personal-agent.ts'

const base = '/api/telegram-personal'
const upload = z.strictObject({
  accountId: z.string(),
  roomId: z.string(),
  text: z.string(),
  replyTo: z.string().optional(),
  file: z.instanceof(File),
})

async function payload(c: Context) {
  const type = c.req.header('content-type')
  if (c.req.path !== base + '/file-draft') {
    if (type !== 'application/json') throw new ScribeError('Expected JSON.', 415)
    return c.req.json().catch(() => {
      throw new ScribeError('Invalid request.', 400)
    })
  }
  if (!type?.startsWith('multipart/form-data;'))
    throw new ScribeError('Choose one attachment.', 415)
  const { file, ...rest } = upload.parse(await c.req.parseBody({ all: true }))
  return {
    ...rest,
    file: { name: file.name, type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) },
  }
}

// Registered behind the same device and origin checks as the private journal.
// No generic TDLib or CLI operation is exposed here.
export function addPersonal(
  app: Hono,
  directory: string,
  pairing: Pairing | undefined,
  sample: boolean,
  service?: ScribeService,
) {
  const client = (pairing || sample) && typeof service === 'object' ? service : undefined
  client?.attachWork((signal) => writeJournal(directory, (store) => store.personalWork(signal)))
  const unavailable =
    !pairing && !sample ? 'unpaired' : typeof service === 'string' ? service : 'off'
  const agent = sample
    ? sampleAgent
    : pairing && process.env.PITESER_TOOLS === 'on' && process.env.PITESER_TELEGRAM_AGENTS === 'on'
      ? personalAgent(directory)
      : undefined
  function auth(c: Context) {
    if (!pairing) return { session: 'demo', active: () => sample }
    const id = sessionId(deviceToken(c.req.header('cookie')) ?? '')
    return { session: id, active: () => pairing.activeId(id) }
  }
  app.get(base + '/status', async (c) => {
    if (!client) return c.json({ status: unavailable, sample })
    try {
      if (pairing) client.expire((id) => pairing.activeId(id))
      const ready = await client.connected(auth(c))
      return c.json({
        status: ready ? 'ready' : 'login',
        sample,
        agents: !!agent,
        revision: client.revision,
        activity: client.activity,
      })
    } catch {
      return c.json({ status: 'unavailable', sample })
    }
  })
  async function handle(c: Context) {
    if (!client) return c.body(null, 403)
    try {
      const read = c.req.method === 'GET'
      const route = read ? 'GET ' + c.req.path + new URL(c.req.url).search : 'POST ' + c.req.path
      const result = await client.request(route, read ? undefined : await payload(c), {
        ...auth(c),
        ...(agent && { agent }),
        signal: c.req.raw.signal,
      })
      if ('bytes' in result) {
        c.header('Content-Type', 'application/octet-stream')
        c.header('Content-Disposition', 'attachment')
        return c.body(new Uint8Array(result.bytes))
      }
      return c.json(result)
    } catch (error) {
      if (error instanceof ScribeError || error instanceof AttachmentError)
        return c.json({ error: error.message }, { status: error.status })
      if (error instanceof z.ZodError) return c.json({ error: 'Invalid Telegram request.' }, 400)
      return c.json(
        { error: 'Telegram Personal is unavailable. Refresh to check the connection.' },
        503,
      )
    }
  }
  app.get(base, handle)
  app.get(base + '/inbox', handle)
  app.post(base + '/file-draft', bodyLimit({ maxSize: attachmentLimits.bytes + 16384 }), handle)
  app.post(base + '/:action', bodyLimit({ maxSize: 32768 }), handle)
}
