import { deadlineSignal } from '@piteser/core/deadlines'
import { App, LogLevel, webApi } from '@slack/bolt'
import {
  slackMention,
  slackReplyLimit,
  type SlackHistory,
  type SlackMentionTransport,
} from '@piteser/core'
import { z } from 'zod'
import { readSettings, SetupError, type SlackSettings } from './config.ts'
import { slackDirectory, type DirectoryAccess } from './directory.ts'
import { slackHistory } from './history.ts'
import {
  makeRouter,
  SlackReplyRejected,
  type MessageHandler,
  type MentionHandler,
} from './router.ts'
import manifest from '../../../manifest.json' with { type: 'json' }

export { readSettings, SetupError, type SlackSettings }
export { slackVerifier } from './verification.ts'
export { SlackHistoryError, slackHistory } from './history.ts'
export type { MessageHandler, SlackMessage } from './router.ts'

export type SlackFetch = webApi.FetchFunction
export type ConnectorOptions = {
  fetchImpl?: SlackFetch
  report?: (message: string) => void
  onFilePermissions?: (permissions: { read: boolean; send: boolean }) => void
  onMention?: MentionHandler
  onHistory?: (reader: SlackHistory<AbortSignal>) => void
  onMentionTransport?: (transport: SlackMentionTransport) => void
}

const required = manifest.oauth_config.scopes.bot
const postResult = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    channel: slackMention.shape.channelId,
    ts: slackMention.shape.messageTs,
    message: z.object({ thread_ts: slackMention.shape.threadTs.optional() }).optional(),
  }),
  z.object({ ok: z.literal(false), error: z.string().min(1) }),
])
const uncertain = new Set([
  'internal_error',
  'fatal_error',
  'request_timeout',
  'service_unavailable',
])

// A durable decision authorizes exactly one attempt. Use the Web API directly
// so neither an SDK retry nor a redirect can replay an ambiguous public send.
function mentionTransport(
  settings: SlackSettings,
  fetchImpl: SlackFetch,
  signal: AbortSignal,
  access: DirectoryAccess,
): SlackMentionTransport {
  const { teamId, appId, ownerId, botToken } = settings
  return {
    teamId,
    appId,
    ownerId,
    lookupLabel: slackDirectory(settings, access, fetchImpl, signal),
    async send(channel, thread_ts, text) {
      if (
        signal.aborted ||
        !slackMention.shape.channelId.safeParse(channel).success ||
        !slackMention.shape.threadTs.safeParse(thread_ts).success ||
        !text.trim() ||
        text.length > slackReplyLimit
      )
        return 'failed'
      try {
        const response = await fetchImpl('https://slack.com/api/chat.postMessage', {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.any([signal, deadlineSignal(12000)]),
          headers: {
            authorization: 'Bearer ' + botToken,
            'content-type': 'application/json; charset=utf-8',
          },
          body: JSON.stringify({
            channel,
            thread_ts,
            text: text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
            mrkdwn: false,
            parse: 'none',
            link_names: false,
            unfurl_links: false,
            unfurl_media: false,
          }),
        })
        if (response.status === 429) return 'failed'
        if (response.status >= 500) return 'unknown'
        const result = postResult.safeParse(await response.json())
        if (!result.success) return 'unknown'
        const reply = result.data
        if (!reply.ok) return uncertain.has(reply.error) ? 'unknown' : 'failed'
        if (!response.ok || reply.channel !== channel) return 'unknown'
        return reply.message?.thread_ts && reply.message.thread_ts !== thread_ts
          ? 'unknown'
          : 'sent'
      } catch {
        return 'unknown'
      }
    },
  }
}

// In live use the destination stays fixed. The demo injects an in-memory
// Web API responder and returns a loopback WebSocket URL.
function apiOptions(fetchImpl: SlackFetch) {
  return {
    slackApiUrl: 'https://slack.com/api/',
    fetch: fetchImpl,
    timeout: 12000,
    logLevel: LogLevel.ERROR,
    retryConfig: { retries: 0 },
    rejectRateLimitedCalls: true,
  }
}

export async function checkInstallation(
  settings: SlackSettings,
  fetchImpl: SlackFetch = globalThis.fetch,
) {
  const { teamId, ownerId, appId, botToken } = settings
  const api = new webApi.WebClient(botToken, apiOptions(fetchImpl))
  let auth
  try {
    auth = await api.auth.test()
  } catch {
    throw new SetupError('Slack auth.test failed. Check the bot token, installation and network.')
  }
  if (!auth.ok || !auth.user_id || !auth.bot_id)
    throw new SetupError('Expected an installed Slack bot.')
  if (auth.team_id !== teamId) throw new SetupError('Bot workspace differs from SLACK_TEAM_ID.')
  if (auth.user_id === ownerId) throw new SetupError('Use your human ID for SLACK_OWNER_ID.')
  if (auth.app_id && auth.app_id !== appId) throw new SetupError('Bot belongs to a different app.')
  const scopes = auth.response_metadata?.scopes
  if (Array.isArray(scopes)) {
    const missing = required.filter((s) => !scopes.includes(s))
    if (missing.length)
      throw new SetupError('Reinstall with missing scopes ' + missing.join(', ') + '.')
  }
  return Object.freeze({
    teamId,
    ownerId,
    appId,
    botId: auth.bot_id,
    botUserId: auth.user_id,
    appVerified: auth.app_id === appId,
    scopesVerified: Array.isArray(scopes),
    directory: {
      people: scopes?.includes('users:read') === true,
      channels:
        scopes?.includes('channels:read') === true || scopes?.includes('groups:read') === true,
    },
    files: {
      read: scopes?.includes('files:read') === true,
      send: scopes?.includes('files:write') === true,
    },
  })
}

// Public boundary for any future runtime. Invoke once per Slack installation.
// handler(message) returns text or null, synchronously or asynchronously.
export async function createSlackConnector(
  settings: SlackSettings,
  handler: MessageHandler,
  options: ConnectorOptions = {},
) {
  if (typeof handler !== 'function') throw new TypeError('Provide a message handler')
  const { fetchImpl = globalThis.fetch, report = console.error } = options
  const identity = await checkInstallation(settings, fetchImpl)
  options.onFilePermissions?.(identity.files)
  const controller = new AbortController()
  const history = slackHistory(settings, identity, fetchImpl, controller.signal)
  options.onHistory?.(history)
  options.onMentionTransport?.({
    ...mentionTransport(settings, fetchImpl, controller.signal, identity.directory),
    async confirmDirect(request) {
      // Recheck membership, unshared status and the live, unedited tag before
      // publishing findings. Names and a saved notification are insufficient.
      const signal = AbortSignal.any([controller.signal, deadlineSignal(30000)])
      const current = await history.replay(request, signal)
      const folded = (s: string) => s.trim().replace(/\s+/gu, ' ')
      return (
        !signal.aborted &&
        !!current &&
        current.observed === 'direct' &&
        current.researchOnly === true &&
        current.sender === 'bot' &&
        current.senderId === request.senderId &&
        current.teamId === request.teamId &&
        current.appId === request.appId &&
        current.channelId === request.channelId &&
        current.threadTs === request.threadTs &&
        current.messageTs === request.messageTs &&
        folded(current.text) === folded(request.text)
      )
    },
  })
  const app = new App({
    token: settings.botToken,
    appToken: settings.appToken,
    botId: identity.botId,
    botUserId: identity.botUserId,
    socketMode: true,
    convoStore: false,
    logLevel: LogLevel.ERROR,
    clientOptions: apiOptions(fetchImpl),
    installerOptions: { clientOptions: { ...apiOptions(fetchImpl), retryConfig: { retries: 2 } } },
  })
  const route = makeRouter(
    identity,
    handler,
    async (reply, tracked) => {
      const response = await app.client.chat.postMessage(reply).catch((error: unknown) => {
        if (
          error instanceof webApi.WebAPIRateLimitedError ||
          (error instanceof webApi.WebAPIPlatformError && !uncertain.has(error.data.error))
        )
          throw new SlackReplyRejected()
        throw error
      })
      if (
        !response.ok ||
        (tracked &&
          (!slackMention.shape.messageTs.safeParse(response.ts).success ||
            response.channel !== reply.channel ||
            (response.message?.thread_ts !== undefined &&
              response.message.thread_ts !== reply.thread_ts)))
      )
        throw new Error('Slack did not confirm the reply')
    },
    report,
    options.onMention,
  )
  const receive = async ({ body }: { body: unknown }) => {
    await route(body)
  }
  app.event('message', receive)
  app.event('app_mention', receive)
  app.error(async () => report('Slack event processing failed. Check your installation.'))
  return Object.freeze({
    async start() {
      await app.start()
    },
    async stop() {
      controller.abort()
      await app.stop()
    },
  })
}
