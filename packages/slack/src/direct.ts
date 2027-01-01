import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { WebAPIPlatformError, WebAPIRateLimitedError } from '@slack/web-api'
import { displayName, SetupError } from '@piteser/core'
import { z } from 'zod'
import type { SlackFetch } from './installation.ts'
import { dmSource, privateClient, type SlackPersonal } from './personal.ts'

export const dmCommand = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('review'),
    source: dmSource,
    text: z
      .string()
      .trim()
      .min(1)
      .max(4000)
      .refine((text) => !text.includes('\0')),
  }),
  z.strictObject({ action: z.enum(['cancel', 'send']), revision: z.uuid() }),
])
export type DmCommand = z.infer<typeof dmCommand>
export type DmSender = { id: string; name: string }
export type DmPreview = {
  revision: string
  expiresAt: number
  from: DmSender
  to: NonNullable<Awaited<ReturnType<SlackPersonal['dmTarget']>>>
  text: string
  threaded: boolean
}
export type DmResult = { status: 'sent' | 'unknown' | 'rejected' | 'cancelled' }
export class DmError extends Error {}
type Device = { session: string; active: () => boolean }
type Review = Extract<DmCommand, { action: 'review' }>
type Pending = { source: Review['source']; preview: DmPreview; timer: NodeJS.Timeout }

// Keep the reader and bot grants unchanged. Only this service can use the
// separate user grant, and only for a reviewed reply in its owner's existing IM.
export async function openSlackDm(
  env: Readonly<Record<string, string | undefined>>,
  reader: SlackPersonal | undefined,
  fetchImpl: SlackFetch = globalThis.fetch,
  now = Date.now,
) {
  const mode = env.PITESER_SLACK_DM_REPLIES?.trim() || 'off'
  if (mode === 'off') return
  if (mode !== 'on') throw new SetupError('Set PITESER_SLACK_DM_REPLIES to on or off.')
  if (env.PITESER_PAIRED_WEB !== 'on' || !reader)
    throw new SetupError('Reviewed DM replies require paired Slack Personal.')
  const token = env.SLACK_DM_USER_TOKEN?.trim() || ''
  if (!/^xoxp-\S+$/.test(token) || token === env.SLACK_USER_TOKEN?.trim())
    throw new SetupError('Set a separate SLACK_DM_USER_TOKEN for personal DM replies.')
  const api = privateClient(token, fetchImpl)
  const auth = await api.auth.test().catch(() => {
    throw new SetupError('Could not verify SLACK_DM_USER_TOKEN.')
  })
  const scopes = auth.response_metadata?.scopes
  if (
    !auth.ok ||
    auth.bot_id ||
    auth.user_id !== reader.account.ownerId ||
    auth.team_id + ':' + auth.user_id !== reader.account.id ||
    !scopes?.includes('chat:write') ||
    scopes.some((s) => s !== 'chat:write' && s !== 'identify')
  )
    throw new SetupError(
      'Use an owner grant for this workspace with only chat:write for DM replies.',
    )
  const sender = { id: auth.user_id, name: displayName(auth.user) || 'You' }
  const target = reader.dmTarget
  const pending = new Map<string, Pending>()
  function forget(session: string) {
    clearTimeout(pending.get(session)?.timer)
    pending.delete(session)
  }

  async function review({ source, text }: Review, device: Device): Promise<DmPreview> {
    const to = await target(source)
    if (!to) throw new DmError('Could not verify the DM and its sender. Refresh Slack.')
    if (!device.active()) throw new DmError('Pair this device again.')
    const ttl = 5 * 60_000
    const preview = {
      revision: randomUUID(),
      expiresAt: now() + ttl,
      from: sender,
      to,
      text,
      threaded: source.thread !== source.message,
    }
    forget(device.session)
    const timer = setTimeout(() => forget(device.session), ttl).unref()
    pending.set(device.session, { source, preview, timer })
    return preview
  }

  async function decide(command: Exclude<DmCommand, Review>, device: Device): Promise<DmResult> {
    const draft = pending.get(device.session)
    if (!draft || draft.preview.revision !== command.revision)
      throw new DmError('This review is no longer valid. Check Slack before reviewing again.')
    // Consume before the first await. A duplicate request or a restart cannot replay it.
    forget(device.session)
    if (command.action === 'cancel') return { status: 'cancelled' }
    const { preview, source } = draft
    if (preview.expiresAt <= now()) throw new DmError('Review expired. Review the DM again.')
    const to = await target(source)
    if (!isDeepStrictEqual(to, preview.to) || preview.expiresAt <= now() || !device.active())
      throw new DmError('The message, recipient or review changed. Review the DM again.')
    try {
      const result = await api.chat.postMessage({
        channel: source.channel,
        ...(preview.threaded && { thread_ts: source.thread }),
        text: preview.text,
        mrkdwn: false,
        parse: 'none',
        link_names: false,
        unfurl_links: false,
        unfurl_media: false,
        unfurl_app_links: false,
      })
      if (
        !result.ok ||
        !result.ts ||
        result.channel !== source.channel ||
        (result.message?.user && result.message.user !== sender.id)
      )
        return { status: 'unknown' }
      return { status: 'sent' }
    } catch (error) {
      // No automatic retries, especially after an ambiguous transport failure.
      if (
        error instanceof WebAPIRateLimitedError ||
        (error instanceof WebAPIPlatformError &&
          [
            'channel_not_found',
            'cannot_dm_bot',
            'user_not_found',
            'missing_scope',
            'invalid_auth',
            'not_in_channel',
            'no_permission',
            'restricted_action',
            'is_archived',
            'ratelimited',
            'msg_too_long',
          ].includes(error.data.error))
      )
        return { status: 'rejected' }
      return { status: 'unknown' }
    }
  }
  return { sender, review, decide, forget }
}

export type SlackDm = NonNullable<Awaited<ReturnType<typeof openSlackDm>>>
