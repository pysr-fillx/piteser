export class SetupError extends Error {}

export function readSettings(env) {
  function get(key, pattern) {
    const value = env[key]?.trim()
    if (!value || !pattern.test(value)) throw new SetupError('Check ' + key + ' in .env.')
    return value
  }
  return Object.freeze({
    teamId: get('SLACK_TEAM_ID', /^T[A-Z0-9]+$/),
    ownerId: get('SLACK_OWNER_ID', /^[UW][A-Z0-9]+$/),
    appId: get('SLACK_APP_ID', /^A[A-Z0-9]+$/),
    botToken: get('SLACK_BOT_TOKEN', /^xoxb-\S+$/),
    appToken: get('SLACK_APP_TOKEN', /^xapp-\S+$/)
  })
}
