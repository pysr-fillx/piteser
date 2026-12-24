import { App, LogLevel, webApi } from '@slack/bolt'
import { readSettings, SetupError, type SlackSettings } from './config.ts'
import { makeRouter, type MessageHandler } from './router.ts'
import manifest from '../../../manifest.json' with { type: 'json' }

export { readSettings, SetupError, type SlackSettings }
export type { MessageHandler, SlackMessage } from './router.ts'

export type SlackFetch = webApi.FetchFunction
export type ConnectorOptions = {
  fetchImpl?: SlackFetch
  report?: (message: string) => void
  onFilePermissions?: (permissions: { read: boolean; send: boolean }) => void
}

const required = manifest.oauth_config.scopes.bot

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
    async (reply) => {
      const response = await app.client.chat.postMessage(reply)
      if (!response.ok) throw new Error('Slack did not confirm the reply')
    },
    report,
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
      await app.stop()
    },
  })
}
