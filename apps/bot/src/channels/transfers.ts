import { deadlineSignal } from '@piteser/core/deadlines'
import { z } from 'zod'
import type { SlackSettings } from '@piteser/slack'
import { normalizeAttachment } from '@piteser/core/file-check'
import type { ChannelTransfer } from './files.ts'
import type { TelegramSettings } from './telegram.ts'

// Verify the actual byte count even when the provider sends a chunked
// response, a misleading Content-Length or a compressed payload.
async function read(response: Response, expected: number) {
  if (!response.ok || !response.body) throw new Error('File unavailable.')
  const bytes = new Uint8Array(expected)
  let offset = 0
  for await (const part of response.body) {
    if (offset + part.byteLength > expected) throw new Error('File changed.')
    bytes.set(part, offset)
    offset += part.byteLength
  }
  if (offset !== expected) throw new Error('File changed.')
  return bytes
}

function transport(fetchImpl: typeof fetch, signal: AbortSignal) {
  return (url: string, init: RequestInit) =>
    fetchImpl(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.any([signal, deadlineSignal(30000)]),
    })
}

// Only Slack-hosted downloads can receive a bearer token. An upload gets a
// signed URL and never receives the bot token. Reject remote files and redirects.
function slackURL(raw: string, upload = false) {
  const url = new URL(raw)
  if (
    url.origin !== 'https://files.slack.com' ||
    url.username ||
    url.password ||
    url.hash ||
    !url.pathname.startsWith(upload ? '/upload/' : '/files-pri/')
  )
    throw new Error('Unsupported Slack file.')
  return url.href
}
const fileInfo = z.object({
  ok: z.literal(true),
  file: z.object({
    id: z.string(),
    name: z.string(),
    mimetype: z.string(),
    size: z.int(),
    user: z.string(),
    mode: z.literal('hosted'),
    is_external: z.literal(false).optional(),
    url_private_download: z.string().optional(),
    url_private: z.string().optional(),
    ims: z.array(z.string()).optional(),
    shares: z.object({ private: z.record(z.string(), z.unknown()).optional() }).optional(),
  }),
})
const uploadInfo = z.object({
  ok: z.literal(true),
  upload_url: z.string(),
  file_id: z.string().regex(/^F[A-Z0-9]+$/),
})
const completed = z.object({ ok: z.literal(true), files: z.array(z.object({ id: z.string() })) })

export function slackTransfer(
  settings: SlackSettings,
  permissions: { read: boolean; send: boolean },
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): ChannelTransfer {
  const request = transport(fetchImpl, signal)
  const headers = { authorization: 'Bearer ' + settings.botToken }
  async function api(
    method: 'files.info' | 'files.getUploadURLExternal' | 'files.completeUploadExternal',
    body: Record<string, string>,
  ) {
    const result = await request('https://slack.com/api/' + method, {
      method: 'POST',
      headers,
      body: new URLSearchParams(body),
    })
    if (!result.ok) throw new Error('Slack unavailable.')
    return result.json() as Promise<unknown>
  }
  return {
    source: 'slack',
    account: [settings.teamId, settings.appId, settings.ownerId],
    ...permissions,
    async download(item, [chat]) {
      if (!permissions.read) throw new Error('File downloads disabled.')
      const { file } = fileInfo.parse(await api('files.info', { file: item.ref }))
      const metadata = normalizeAttachment({
        name: file.name,
        type: file.mimetype,
        size: file.size,
      })
      if (
        file.id !== item.ref ||
        file.user !== settings.ownerId ||
        metadata.size !== item.size ||
        metadata.name !== item.name ||
        metadata.type !== item.type ||
        (!file.ims?.includes(chat) && !Object.hasOwn(file.shares?.private ?? {}, chat))
      )
        throw new Error('Slack file changed.')
      const url = slackURL(file.url_private_download ?? file.url_private ?? '')
      return read(await request(url, { headers }), metadata.size)
    },
    async upload([channel, thread], file, text, valid) {
      if (!permissions.send || !valid()) return 'failed'
      let start
      try {
        start = uploadInfo.parse(
          await api('files.getUploadURLExternal', {
            filename: file.name,
            length: String(file.bytes.byteLength),
          }),
        )
        const url = slackURL(start.upload_url, true)
        if (!valid()) return 'failed'
        const uploaded = await request(url, {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream' },
          body: Uint8Array.from(file.bytes),
        })
        if (!uploaded.ok || !valid()) return 'failed'
      } catch {
        // Upload slots and staged bytes are never shared with a conversation
        // until Slack accepts the completion request below.
        return 'failed'
      }
      const result = await api('files.completeUploadExternal', {
        channel_id: channel,
        thread_ts: thread,
        files: JSON.stringify([{ id: start.file_id, title: file.name }]),
        ...(text ? { initial_comment: text } : {}),
      })
      if (z.object({ ok: z.literal(false) }).safeParse(result).success) return 'failed'
      return completed.parse(result).files.some((entry) => entry.id === start.file_id)
        ? 'sent'
        : 'unknown'
    },
  }
}

const location = z.object({
  ok: z.literal(true),
  result: z.object({
    file_path: z.string().regex(/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)?$/),
    file_size: z.int().positive(),
  }),
})
const delivered = z.object({
  ok: z.literal(true),
  result: z.object({
    message_id: z.int().positive(),
    chat: z.object({ id: z.int(), type: z.literal('private') }),
  }),
})

export function telegramTransfer(
  settings: TelegramSettings,
  botId: number,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): ChannelTransfer {
  const request = transport(fetchImpl, signal)
  const origin = 'https://api.telegram.org/'
  const root = origin + 'bot' + settings.botToken + '/'
  const owner = String(settings.ownerId)
  return {
    source: 'telegram',
    account: [String(botId), owner],
    read: true,
    send: true,
    async download(item, [chat]) {
      if (chat !== owner) throw new Error('Unexpected owner.')
      const result = await request(root + 'getFile', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ file_id: item.ref }),
      })
      if (!result.ok) throw new Error('File unavailable.')
      const {
        result: { file_path, file_size },
      } = location.parse(await result.json())
      if (file_size !== item.size) throw new Error('File changed.')
      return read(
        await request(origin + 'file/bot' + settings.botToken + '/' + file_path, {}),
        item.size,
      )
    },
    async upload([chat, topic], file, text, valid) {
      if (chat !== owner || !valid()) return 'failed'
      const body = new FormData()
      body.set('chat_id', chat)
      if (topic !== 'main') body.set('message_thread_id', topic)
      body.set('document', new Blob([Uint8Array.from(file.bytes)], { type: file.type }), file.name)
      body.set('disable_content_type_detection', 'true')
      if (text) body.set('caption', text)
      const response = await request(root + 'sendDocument', { method: 'POST', body })
      const result: unknown = await response.json()
      if (z.object({ ok: z.literal(false) }).safeParse(result).success) return 'failed'
      return response.ok && delivered.parse(result).result.chat.id === settings.ownerId
        ? 'sent'
        : 'unknown'
    },
  }
}
