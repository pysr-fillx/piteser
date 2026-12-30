import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { AgentError, type Agent } from '@piteser/agent'
import { attachmentLimits, type Attachment } from '@piteser/core'
import type { ChannelFiles, Paired } from '../channels/files.ts'

export async function readBytes(req: IncomingMessage, limit: number) {
  const tooLarge = () => new AgentError('Request is too large.', 413)
  if (Number(req.headers['content-length']) > limit) throw tooLarge()
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk)
    length += bytes.length
    if (length > limit) throw tooLarge()
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}

export async function jsonBody(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0]?.trim() !== 'application/json')
    throw new AgentError('Expected JSON.', 415)
  const bytes = await readBytes(req, 128 * 1024)
  try {
    return JSON.parse(bytes.toString()) as unknown
  } catch {
    throw new AgentError('Expected valid JSON.')
  }
}

// A private send is one upload and one destination, parsed without any
// temporary files. Staged chat or Board file identifiers are never accepted.
export async function fileDraft(req: IncomingMessage) {
  const type = req.headers['content-type']
  if (!type?.startsWith('multipart/form-data;')) throw new AgentError('Expected a file.', 415)
  const bytes = await readBytes(req, attachmentLimits.bytes + 16384)
  try {
    const form = await new Response(bytes, { headers: { 'content-type': type } }).formData()
    const item = form.get('file')
    const detail = form.get('target')
    if (
      Array.from(form.keys()).length !== 2 ||
      !(item instanceof File) ||
      typeof detail !== 'string' ||
      detail.length > 8192
    )
      throw new Error()
    const target = z.record(z.string(), z.unknown()).parse(JSON.parse(detail))
    const file = {
      name: item.name,
      type: item.type,
      bytes: new Uint8Array(await item.arrayBuffer()),
    }
    return { target, file }
  } catch {
    throw new AgentError('Choose one file and a valid destination.')
  }
}

type Content = { attachment: Omit<Attachment, 'id'>; bytes: Uint8Array }
export function binary(res: ServerResponse, content: Content, inline = false) {
  const { attachment, bytes } = content
  if (inline && !attachment.type.startsWith('image/'))
    throw new AgentError('Only images can be previewed.', 415)
  const name = encodeURIComponent(attachment.name).replace(
    /['()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16),
  )
  res.writeHead(200, {
    'Content-Type': attachment.type,
    'Content-Length': bytes.byteLength,
    'Content-Disposition': (inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + name,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
  })
  res.end(bytes)
}

export async function fileRequest(
  route: string,
  req: IncomingMessage,
  res: ServerResponse,
  agent: Agent,
  auth: Paired,
  json: (res: ServerResponse, value: unknown) => void,
  channels?: ChannelFiles,
) {
  const { session, active } = auth
  const ensure = () => {
    if (!active()) throw new AgentError('Pair this device again.', 401)
  }
  if (route === 'POST /api/attachments') {
    const encoded = req.headers['x-file-name']
    let name: string
    try {
      if (typeof encoded !== 'string') throw new Error()
      name = decodeURIComponent(encoded)
    } catch {
      throw new AgentError('Choose a valid file name.')
    }
    const type = req.headers['content-type']?.split(';')[0] ?? ''
    const bytes = await readBytes(req, attachmentLimits.bytes)
    ensure()
    return json(res, agent.files.upload({ name, type, bytes }, 'web', session))
  }
  const member = /^(GET|DELETE) \/api\/attachments\/([a-f0-9-]+)(\?inline=1)?$/.exec(route)
  if (member) {
    const id = z.uuid().parse(member[2])
    if (member[1] === 'GET') {
      const content = agent.files.read(id, session, (kind, target) =>
        agent.scope.canRead(kind, target),
      )
      return binary(res, content, Boolean(member[3]))
    }
    if (member[3]) throw new AgentError('Invalid file operation.')
    agent.files.remove(id, session)
    return json(res, { ok: true })
  }
  if (route === 'GET /api/channel-files') {
    const disabled = { enabled: false, read: false, send: false }
    return json(
      res,
      channels?.list() ?? {
        capabilities: { slack: disabled, telegram: disabled },
        conversations: [],
      },
    )
  }
  if (!channels) throw new AgentError('Channel files are unavailable.', 503)
  const item = /^GET \/api\/channel-files\/([a-f0-9-]+)$/.exec(route)
  if (item) {
    const result = await channels.download(z.uuid().parse(item[1]), auth)
    ensure()
    return binary(res, result)
  }
  if (route === 'POST /api/channel-files/draft') {
    const { target, file } = await fileDraft(req)
    ensure()
    return json(res, channels.prepare(target, file, auth))
  }
  if (route === 'POST /api/channel-files/decide') {
    const result = await channels.decide(await jsonBody(req), auth)
    ensure()
    return json(res, result)
  }
  throw new AgentError('Not found.', 404)
}
