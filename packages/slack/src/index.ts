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
import { apiOptions, checkInstallation, type SlackFetch } from './installation.ts'

export { readSettings, SetupError, checkInstallation, type SlackFetch, type SlackSettings }
export { slackVerifier } from './verification.ts'
export { SlackHistoryError, slackHistory } from './history.ts'
export type { MessageHandler, SlackMessage } from './router.ts'

export type ConnectorOptions = {
  fetchImpl?: SlackFetch
  report?: (message: string) => void
  onFilePermissions?: (permissions: { read: boolean; send: boolean }) => void
  onMention?: MentionHandler
  onHistory?: (reader: SlackHistory<AbortSignal>) => void
  onMentionTransport?: (transport: SlackMentionTransport) => void
}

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
