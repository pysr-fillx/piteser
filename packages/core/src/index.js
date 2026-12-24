// This is the only application logic. The connector owns delivery and credentials.
export function onMessage({ text }) {
  if (text.toLowerCase() === 'ping') return 'Pong! Slack is connected.'
  if (text.toLowerCase() === 'help') return 'Send ping to test the Slack connection.'
  return null
}
