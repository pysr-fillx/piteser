// Loaded only via --import in isolated CLI tests. Never forward a request.
import { registerHooks } from 'node:module'
import { auth } from './fixture.ts'

const port = process.env.MOCK_SLACK_PORT

// Exercise the real preflight with the listener dependencies unavailable.
// Keep this deterministic even when the runner has a warm module cache.
if (process.argv[2] === '--doctor') {
  const runtime = new Set(['@slack/socket-mode', 'node:sqlite'])
  registerHooks({
    resolve(specifier, context, next) {
      if (runtime.has(specifier)) throw new Error('Unexpected preflight dependency ' + specifier)
      return next(specifier, context)
    },
  })
}

let calls = 0
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.origin === 'https://api.notion.com' && init?.method === 'GET') {
    const id = '43501268-cb20-490b-8c09-7389c0517350'
    if (url.pathname === '/v1/users/me') return Response.json({ object: 'user', type: 'bot', id })
    const page = '1645235d-93f1-4d5b-b056-ad6d04926e3f'
    if (url.pathname === '/v1/pages/' + page)
      return Response.json({
        object: 'page',
        id: page,
        in_trash: false,
        parent: { type: 'workspace' },
        last_edited_time: '2026-12-25T09:00:00.000Z',
        last_edited_by: { id },
        properties: { title: { type: 'title', title: [{ plain_text: 'private plan' }] } },
      })
    if (process.argv[2] !== '--doctor' && url.pathname === '/v1/blocks/' + page + '/children')
      return Response.json({ object: 'list', results: [], has_more: false, next_cursor: null })
  }
  if (url.origin === 'https://slack.com') {
    if (url.pathname === '/api/auth.test') return Response.json(auth)
    if (port && url.pathname === '/api/apps.connections.open') {
      return Response.json({ ok: true, url: 'ws://127.0.0.1:' + port })
    }
  }
  const method = url.pathname.split('/').at(-1)
  if (url.origin === 'https://api.telegram.org') {
    if (method === 'getMe') return Response.json({ ok: true, result: { id: 8, is_bot: true } })
    if (method === 'getUpdates') {
      if (typeof init?.body !== 'string') throw new Error('Expected a JSON body')
      const { offset } = JSON.parse(init.body)
      if (calls++ === 0 && offset === 0) {
        const message = {
          message_id: 123,
          text: 'ask this must be stored only',
          from: { id: 7, is_bot: false },
          chat: { id: 7, type: 'private' },
          date: 1731000000,
          message_thread_id: 42,
        }
        return Response.json({
          ok: true,
          result: [
            { update_id: 10, message },
            { update_id: 11, message: { ...message, from: { id: 9, is_bot: false } } },
            { update_id: 12, message: { ...message, chat: { id: 7, type: 'group' } } },
            { update_id: 13, message: { ...message, forward_origin: { type: 'user' } } },
            {
              update_id: 14,
              message: {
                ...message,
                message_id: 124,
                text: undefined,
                caption: 'owner photo',
                photo: [
                  { file_id: 'small', file_size: 500 },
                  { file_id: 'large', file_size: 700 },
                ],
              },
            },
          ],
        })
      }
      if (calls === 2 && offset === 15) {
        process.send?.({ type: 'polled', offset })
        return new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('shutdown')), {
            once: true,
          })
        })
      }
    }
  }
  process.send?.({ type: 'unexpected request' })
  throw new Error('Unexpected API request')
}
