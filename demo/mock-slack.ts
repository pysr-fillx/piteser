// Loaded only via --import in isolated CLI tests. Never forward a request.
import { registerHooks } from 'node:module'
import { auth } from './fixture.ts'

const port = process.env.MOCK_SLACK_PORT

// Exercise the real preflight with the listener dependencies unavailable.
// Keep this deterministic even when the runner has a warm module cache.
if (process.argv[2] === '--doctor') {
  const runtime = new Set([
    '@slack/bolt',
    '@piteser/agent',
    '@piteser/models',
    '@piteser/telegram',
    'node:sqlite',
  ])
  registerHooks({
    resolve(specifier, context, next) {
      if (runtime.has(specifier)) throw new Error('Unexpected preflight dependency ' + specifier)
      return next(specifier, context)
    },
  })
}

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
