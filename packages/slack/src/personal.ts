import {
  LogLevel,
  WebAPIPlatformError,
  WebAPIRateLimitedError,
  WebClient,
  type WebAPICallResult,
} from '@slack/web-api'
import { attachment, displayName, SetupError } from '@piteser/core'
import { z } from 'zod'
import manifest from '../../../manifest.slack-personal.json' with { type: 'json' }
import { apiOptions, type SlackFetch } from './installation.ts'
import type { readSlackPersonalSettings } from './config.ts'

export { readSlackPersonalSettings } from './config.ts'

type Settings = NonNullable<ReturnType<typeof readSlackPersonalSettings>>
const scopes = manifest.oauth_config.scopes.user
const stamp = z.string().regex(/^\d{1,12}\.\d{1,9}$/)
const channel = z.string().regex(/^[CDG][A-Z0-9]{1,127}$/)
export const dmSource = z.strictObject({
  channel: z.string().regex(/^D[A-Z0-9]{1,127}$/),
  message: stamp,
  thread: stamp,
  sender: z.string().regex(/^[UW][A-Z0-9]{1,127}$/),
})
export type DmSource = z.infer<typeof dmSource>
export const slackArchiveQuery = z.strictObject({
  search: z
    .string()
    .max(200)
    .refine((value) => !value.includes('\0')),
  channel: channel.optional(),
  thread: stamp.optional(),
  before: z.strictObject({ ts: stamp, channel }).optional(),
})
const cursor = z.string().min(1).max(2048).optional()
const page = z.strictObject({ cursor })
export const slackRead = z.discriminatedUnion('read', [
  page.extend({ read: z.literal('rooms') }),
  page.extend({ read: z.literal('people') }),
  page.extend({
    read: z.literal('messages'),
    channel,
    thread: stamp.optional(),
    boundary: stamp.optional(),
  }),
])
export type SlackRead = z.infer<typeof slackRead>

export class SlackReadError extends Error {
  readonly retryAfter?: number
  readonly reason: 'retry' | 'cursor' | 'denied' | 'thread' | 'auth'
  constructor(message: string, retryAfter?: number, reason: SlackReadError['reason'] = 'retry') {
    super(message)
    this.reason = reason
    if (retryAfter) this.retryAfter = retryAfter
  }
}

function failure(error: unknown) {
  if (error instanceof WebAPIPlatformError) {
    switch (error.data.error) {
      case 'invalid_cursor':
        return new SlackReadError('This page expired. Refresh to start again.', undefined, 'cursor')
      case 'thread_not_found':
        return new SlackReadError('Slack no longer provides this thread.', undefined, 'thread')
      case 'channel_not_found':
      case 'not_in_channel':
      case 'no_permission':
        return new SlackReadError(
          'Slack no longer provides access to this conversation.',
          undefined,
          'denied',
        )
      case 'account_inactive':
      case 'invalid_auth':
      case 'token_expired':
      case 'token_revoked':
      case 'missing_scope':
        return new SlackReadError(
          'Check the Slack Personal grant on the host and run npm run doctor.',
          undefined,
          'auth',
        )
    }
  }
  return new SlackReadError('Could not read Slack Personal. Try again.')
}

const file = z.object({
  id: z.string().regex(/^F[A-Z0-9]+$/),
  name: z.string().nullish(),
  mimetype: z.string().optional(),
  size: z.int().nonnegative().optional(),
})
const item = z.object({
  type: z.literal('message'),
  ts: stamp,
  thread_ts: stamp.optional(),
  latest_reply: stamp.optional().catch(undefined),
  reply_count: z.int().nonnegative().optional(),
  hidden: z.boolean().optional(),
  subtype: z.string().optional(),
  user: z.string().optional(),
  bot_id: z.string().optional(),
  bot_profile: z.object({ name: z.string().optional() }).optional(),
  username: z.string().optional(),
  text: z.string().optional(),
  files: z.array(z.unknown()).optional(),
  blocks: z.array(z.unknown()).optional(),
  attachments: z
    .array(
      z.object({
        text: z.string().optional(),
        fallback: z.string().optional(),
        title: z.string().optional(),
      }),
    )
    .optional()
    .catch(undefined),
})

// App messages can be composed entirely of Block Kit fields. Keep the
// visible text without forwarding interactive controls or block payloads.
function blockText(value: unknown, depth = 0): string {
  if (!value || typeof value !== 'object' || depth > 6) return ''
  if (Array.isArray(value))
    return value
      .map((v) => blockText(v, depth + 1))
      .filter(Boolean)
      .join('\n')
  if ('text' in value)
    return typeof value.text === 'string' ? value.text : blockText(value.text, depth + 1)
  if ('fields' in value) return blockText(value.fields, depth + 1)
  if ('elements' in value) return blockText(value.elements, depth + 1)
  return ''
}

// This projection is deliberately separate from InboundEvent. Reading as the
// owner must never feed the journal, Work, tools or the bot reply queue.
function project(value: unknown) {
  const parsed = item.safeParse(value)
  if (!parsed.success) return []
  const m = parsed.data
  if (m.hidden || ['message_deleted', 'message_changed', 'tombstone'].includes(m.subtype ?? ''))
    return []
  const attachments = (m.files ?? []).flatMap((value) => {
    const result = file.safeParse(value)
    if (!result.success) return []
    const { id, name, mimetype, size } = result.data
    return [attachment(id, name, mimetype, size)]
  })
  const text =
    m.text ||
    m.attachments
      ?.map((a) => a.text || a.fallback || a.title)
      .filter(Boolean)
      .join('\n') ||
    blockText(m.blocks)
  return [
    {
      id: m.ts,
      threadId: m.thread_ts ?? m.ts,
      replies: m.reply_count ?? 0,
      ...(m.latest_reply && { latestReply: m.latest_reply }),
      senderId: m.user || m.bot_id || 'Slack',
      senderLabel: displayName(m.username || m.bot_profile?.name),
      createdAt: Math.floor(Number(m.ts) * 1000),
      text,
      attachments,
    },
  ]
}

export type SlackMessage = ReturnType<typeof project>[number]
export type SlackRoom = {
  id: string
  type: 'public' | 'private' | 'dm' | 'group'
  name: string
  archived: boolean
}
export type SlackPage<T> = { items: T[]; next?: { cursor?: string; boundary?: string } }
export type SlackAccount = { id: string; ownerId: string; workspace: string; people: boolean }

function nextPage(result: WebAPICallResult) {
  const cursor = result.response_metadata?.next_cursor
  return cursor ? { next: { cursor } } : {}
}

export function privateClient(token: string, fetchImpl: SlackFetch) {
  return new WebClient(token, {
    ...apiOptions(fetchImpl),
    allowAbsoluteUrls: false,
    // The SDK can log response_metadata.messages verbatim, even at ERROR.
    logger: {
      debug() {},
      info() {},
      warn() {},
      error() {},
      setLevel() {},
      setName() {},
      getLevel: () => LogLevel.ERROR,
    },
  })
}

export async function openSlackPersonal(
  settings: Settings,
  fetchImpl: SlackFetch = globalThis.fetch,
) {
  const { teamId, ownerId, userToken } = settings
  const api = privateClient(userToken, fetchImpl)
  const auth = await api.auth.test().catch(() => {
    throw new SetupError('Slack Personal auth.test failed. Check SLACK_USER_TOKEN and the network.')
  })
  if (!auth.ok || auth.bot_id || auth.user_id !== ownerId || auth.team_id !== teamId)
    throw new SetupError('Slack Personal must match SLACK_TEAM_ID and the human SLACK_OWNER_ID.')
  const granted = auth.response_metadata?.scopes
  if (!granted) throw new SetupError('Could not verify Slack Personal user scopes.')
  const missing = scopes.filter((s) => s !== 'users:read' && !granted.includes(s))
  if (missing.length)
    throw new SetupError('Reinstall Slack Personal with user scopes ' + missing.join(', ') + '.')
  // Slack can include the implicit identify scope on user grants.
  if (granted.some((s) => s !== 'identify' && !scopes.includes(s)))
    throw new SetupError('Use only the read-only user scopes in manifest.slack-personal.json.')

  const account: SlackAccount = {
    id: teamId + ':' + ownerId,
    ownerId,
    workspace: displayName(auth.team) || teamId,
    people: granted.includes('users:read'),
  }
  // Respect Slack's per-method Retry-After across tabs and paired devices.
  const blocked = new Map<string, number>()
  let revoked = false
  async function request<T extends WebAPICallResult>(method: string, call: () => Promise<T>) {
    if (revoked)
      throw new SlackReadError('Reconnect Slack Personal on the host.', undefined, 'auth')
    const remaining = Math.ceil(((blocked.get(method) ?? 0) - Date.now()) / 1000)
    if (remaining > 0) throw new SlackReadError('Slack is rate limiting this request.', remaining)
    try {
      const response = await call()
      if (!response.ok) throw new Error()
      return response
    } catch (error) {
      const seconds =
        error instanceof WebAPIRateLimitedError
          ? error.retryAfter
          : error instanceof WebAPIPlatformError && error.data.error === 'ratelimited'
            ? 60
            : 0
      if (seconds > 0) {
        blocked.set(method, Date.now() + seconds * 1000)
        throw new SlackReadError('Slack is rate limiting this request.', seconds)
      }
      const issue = failure(error)
      if (issue.reason === 'auth') revoked = true
      throw issue
    }
  }

  async function rooms(cursor?: string): Promise<SlackPage<SlackRoom>> {
    const result = await request('rooms', () =>
      api.conversations.list({
        types: 'public_channel,private_channel,im,mpim',
        exclude_archived: false,
        limit: 200,
        ...(cursor && { cursor }),
      }),
    )
    if (!result.channels) throw failure(undefined)
    const items: SlackRoom[] = []
    for (const room of result.channels) {
      const id = channel.safeParse(room.id)
      if (!id.success) continue
      const type = room.is_im
        ? 'dm'
        : room.is_mpim
          ? 'group'
          : room.is_private || room.is_group
            ? 'private'
            : 'public'
      items.push({
        id: id.data,
        type,
        name: displayName(type === 'dm' ? room.user : room.name) || id.data,
        archived: !!room.is_archived,
      })
    }
    return { items, ...nextPage(result) }
  }

  async function people(cursor?: string): Promise<SlackPage<{ id: string; name: string }>> {
    if (!account.people) return { items: [] }
    const result = await request('people', () =>
      api.users.list({ limit: 200, ...(cursor && { cursor }) }),
    )
    if (!result.members) throw failure(undefined)
    const items = result.members.flatMap((member) => {
      const name = displayName(member.profile?.display_name || member.real_name || member.name)
      return member.id && name ? [{ id: member.id, name }] : []
    })
    return { items, ...nextPage(result) }
  }

  async function messages(
    input: Extract<SlackRead, { read: 'messages' }>,
  ): Promise<SlackPage<SlackMessage>> {
    const { channel, thread, cursor, boundary } = input
    const args = { channel, limit: 100, ...(cursor && { cursor }) }
    const result = thread
      ? await request('replies', () =>
          api.conversations.replies({ ...args, ts: thread, ...(boundary && { oldest: boundary }) }),
        )
      : await request('history', () =>
          api.conversations.history({ ...args, ...(boundary && { latest: boundary }) }),
        )
    if (!result.messages) throw failure(undefined)
    const items = result.messages.flatMap(project)
    const { next } = nextPage(result)
    if (next) return { items, next: { ...next, ...(boundary && { boundary }) } }
    // Time-paged history is newest first. Replies are oldest first.
    if (result.has_more) {
      const last = stamp.safeParse(result.messages.at(-1)?.ts)
      if (!last.success || last.data === boundary) throw failure(undefined)
      return { items, next: { boundary: last.data } }
    }
    return { items }
  }

  // A saved row, its display name and the browser's sender ID are not proof
  // of the recipient. Resolve the exact original message with the reader.
  async function dmTarget(source: DmSource) {
    const { channel, message, thread, sender } = source
    if (sender === ownerId || sender === 'USLACKBOT') return
    const { channel: dm } = await request('info', () => api.conversations.info({ channel }))
    if (
      dm?.id !== channel ||
      dm.is_im !== true ||
      dm.is_mpim ||
      dm.is_archived ||
      !('user' in dm) ||
      dm.user !== sender
    )
      return
    const range = { channel, inclusive: true, oldest: message, latest: message, limit: 2 }
    const page =
      thread === message
        ? await request('history', () => api.conversations.history(range))
        : await request('replies', () => api.conversations.replies({ ...range, ts: thread }))
    const original = page.messages?.find((m) => m.ts === message)
    if (!original || original.user !== sender || (original.thread_ts ?? original.ts) !== thread)
      return
    const [row] = project(original)
    if (!row) return
    const user = account.people
      ? (await request('user', () => api.users.info({ user: sender }))).user
      : undefined
    if (account.people && (!user || user.id !== sender || user.deleted)) return
    return {
      id: sender,
      name: displayName(user?.profile?.display_name || user?.real_name || user?.name) || sender,
      bot: Boolean(user?.is_bot || user?.is_app_user || original.bot_id),
      text: row.text,
    }
  }

  return {
    account,
    rooms,
    people,
    messages,
    dmTarget,
    get revoked() {
      return revoked
    },
  }
}

export type SlackPersonal = Awaited<ReturnType<typeof openSlackPersonal>>
