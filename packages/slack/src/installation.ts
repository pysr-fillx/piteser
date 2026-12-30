import { LogLevel, WebClient, type FetchFunction } from '@slack/web-api'
import manifest from '../../../manifest.json' with { type: 'json' }
import { SetupError, type SlackSettings } from './config.ts'

export { readSettings } from './config.ts'
export type SlackFetch = FetchFunction

const required = manifest.oauth_config.scopes.bot

// In live use the destination stays fixed. The demo injects an in-memory
// Web API responder and returns a loopback WebSocket URL.
export function apiOptions(fetchImpl: SlackFetch) {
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
  const api = new WebClient(botToken, apiOptions(fetchImpl))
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
