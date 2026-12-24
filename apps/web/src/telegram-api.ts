import { z } from 'zod'
import { setPaired } from './api.ts'
import { fileInfo, privateForm, reviewedFile, saveFile, type FileInfo } from './file-transfer.ts'

const id = z.string().regex(/^-?[1-9]\d*$/)
const account = z.object({ id, name: z.string() })
const room = z
  .object({
    id,
    name: z.string(),
    type: z.enum(['private', 'saved', 'group']),
    approved: z.boolean(),
    accessVersion: z.string().min(1).optional(),
  })
  .refine((room) => !room.approved || Boolean(room.accessVersion))
const message = z.object({
  id,
  sender: z.string(),
  outgoing: z.boolean(),
  text: z.string(),
  createdAt: z.number(),
  editedAt: z.number().optional(),
  eligible: z.boolean(),
  attachment: fileInfo.optional(),
})
const draft = z.object({
  revision: z.uuid(),
  expiresAt: z.number(),
  account,
  room,
  text: z.string(),
  replyTo: message.optional(),
  file: reviewedFile.optional(),
})
const directory = z.union([
  z.object({ status: z.enum(['off', 'login', 'unavailable']) }),
  z.object({
    status: z.literal('ready'),
    account,
    profileScope: z.string().min(1),
    rooms: room.array(),
    more: z.boolean(),
    nextOffset: z.number().int().nonnegative().optional(),
  }),
])
const history = z.object({ messages: message.array(), next: id.optional() })
const counts = z.object({
  messages: z.number(),
  averageWords: z.number(),
  averageCharacters: z.number(),
  withEmoji: z.number(),
  withLineBreak: z.number(),
  withQuestion: z.number(),
  withExclamation: z.number(),
  withGreeting: z.number(),
})
const receipt = z.object({ ok: z.literal(true) })
const decision = z.object({ status: z.enum(['sent', 'denied', 'failed', 'unknown']) })

export type Directory = z.infer<typeof directory>
export type Account = z.infer<typeof account>
export type Room = z.infer<typeof room>
export type Message = z.infer<typeof message>
export type Preview = z.infer<typeof draft>
export type History = z.infer<typeof history>
export type Counts = z.infer<typeof counts>
export type Target = { accountId: string; roomId: string }

export const uncertain = 'Delivery is uncertain. Check Telegram before composing another message.'

// This private client bypasses the workspace query cache, event feed and
// automatic retries. Never reflect a transport error or payload into logs.
async function request(path: string, signal: AbortSignal, body?: unknown) {
  if (!navigator.onLine) throw new Error('Scribe needs a connection. No messages are queued.')
  const response = await fetch('/api/telegram' + path, {
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
    ...(body === undefined
      ? {}
      : body instanceof FormData
        ? { method: 'POST', body }
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
  }).catch(() => {
    throw new Error('Couldn’t reach Scribe. Check your connection.')
  })
  if (response.status === 401) setPaired(false)
  if (!response.ok) {
    if ([401, 403, 409].includes(response.status))
      throw new Error('The account, permissions or message changed. Reopen Scribe to continue.')
    throw new Error('Scribe couldn’t complete this request. Check your connection and try again.')
  }
  return response
}
async function read<T>(
  schema: z.ZodType<T>,
  path: string,
  signal: AbortSignal,
  body?: unknown,
): Promise<T> {
  const response = await request(path, signal, body)
  const result = schema.safeParse(await response.json().catch(() => null))
  if (!result.success)
    throw new Error('Scribe returned an unexpected response. Check for an app update.')
  signal.throwIfAborted()
  return result.data
}

export const telegram = {
  rooms: (signal: AbortSignal, offset: number) =>
    read(directory, '?limit=100&offset=' + offset, signal),
  access: (signal: AbortSignal, target: Target, approve: boolean) =>
    read(z.object({ room }), '/access', signal, { ...target, approve }),
  revokeAll: (signal: AbortSignal, accountId: string) =>
    read(receipt, '/revoke-all', signal, { accountId, confirm: true }),
  messages: (signal: AbortSignal, target: Target, before?: string) =>
    read(history, '/messages', signal, { ...target, before }),
  seen: (signal: AbortSignal, target: Target, messageIds: string[]) =>
    read(receipt, '/view', signal, { ...target, messageIds }),
  style: (signal: AbortSignal, target: Target, messageIds: string[]) =>
    read(counts, '/style', signal, { ...target, messageIds, original: true }),
  download: async (signal: AbortSignal, target: Target, messageId: string, file: FileInfo) =>
    saveFile(await request('/file', signal, { ...target, messageId }), file, signal),
  prepare: (signal: AbortSignal, target: Target, text: string, replyTo?: string, file?: File) =>
    file
      ? read(draft, '/file-draft', signal, privateForm(file, { ...target, text, replyTo }))
      : read(draft, '/draft', signal, { ...target, text, replyTo }),
  decide: (signal: AbortSignal, target: Target, revision: string, approve: boolean) =>
    read(decision, '/decide', signal, { ...target, revision, approve }),
}
