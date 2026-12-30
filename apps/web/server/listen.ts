import { serve } from '@hono/node-server'
import { messagesApp } from './app.ts'
import { startTimers } from './local.ts'

export function listen(directory: string, sample: Record<string, string> | null = null) {
  const port = Number(
    process.env.PITESER_WEB_PORT || process.env.PITESER_DASHBOARD_PORT || (sample ? 4174 : 4173),
  )
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Choose a valid PITESER_WEB_PORT.')
  const timers = startTimers(directory)
  const app = messagesApp(directory, sample, timers.refresh)
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, () => {
    console.log('Piteser ' + (sample ? 'sample ' : '') + 'messages at http://127.0.0.1:' + port)
  })
  server.once('close', timers.stop)
  return server
}
