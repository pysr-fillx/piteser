// Loaded only via --import in isolated CLI tests. Never forward a request.
import { auth } from './fixture.ts'

const port = process.env.MOCK_SLACK_PORT

globalThis.fetch = async (input) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.origin === 'https://slack.com') {
    if (url.pathname === '/api/auth.test') return Response.json(auth)
    if (port && url.pathname === '/api/apps.connections.open') {
      return Response.json({ ok: true, url: 'ws://127.0.0.1:' + port })
    }
  }
  throw new Error('Unexpected API call')
}
