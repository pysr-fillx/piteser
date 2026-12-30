// No environment variables or Slack account are used by the demo.
export const settings = Object.freeze({
  teamId: 'TTEST',
  ownerId: 'UOWNER',
  appId: 'ATEST',
  botToken: 'xoxb-fixture',
  appToken: 'xapp-fixture',
})
export const env = {
  SLACK_APP_ID: settings.appId,
  SLACK_OWNER_ID: settings.ownerId,
  SLACK_TEAM_ID: settings.teamId,
  SLACK_APP_TOKEN: settings.appToken,
  SLACK_BOT_TOKEN: settings.botToken,
}
export const auth = { ok: true, user_id: 'UBOT', bot_id: 'BBOT', team_id: 'TTEST' }
export const identity = {
  appVerified: false,
  botId: 'BBOT',
  teamId: 'TTEST',
  ownerId: 'UOWNER',
  appId: 'ATEST',
  botUserId: 'UBOT',
}
export function message(
  event: Record<string, unknown> & { thread_ts?: string } = {},
  overrides: Record<string, unknown> = {},
) {
  return {
    type: 'event_callback',
    team_id: 'TTEST',
    api_app_id: 'ATEST',
    event_id: 'Ev1',
    event_time: 1731000000,
    authorizations: [
      { team_id: 'TTEST', user_id: 'UBOT', is_bot: true, is_enterprise_install: false },
    ],
    event: {
      type: 'message',
      user: 'UOWNER',
      text: 'ping',
      channel: 'DDM',
      channel_type: 'im',
      ts: '1731000000.001000',
      ...event,
    },
    ...overrides,
  }
}
export const mention = message(
  {
    type: 'app_mention',
    channel_type: 'channel',
    channel: 'CTEST',
    text: '<@UBOT> ping',
    thread_ts: '1730999000.123456',
  },
  { event_id: 'Ev2' },
)
