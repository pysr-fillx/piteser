import { LogLevel, SocketModeClient } from '@slack/socket-mode'
import type { Append, Channel } from '@piteser/core'
import { SetupError, type SlackSettings } from './config.ts'
import { normalize, type Identity } from './router.ts'
import { apiOptions, checkInstallation, type SlackFetch } from './installation.ts'

export { readSettings, type SlackSettings } from './config.ts'
export { checkInstallation, type SlackFetch }
export { normalize } from './router.ts'

type Envelope = { type: string; body: unknown; ack: () => Promise<void> }

export function receiver(identity: Identity, append: Append, report = console.error) {
  return async ({ type, body, ack }: Envelope) => {
    if (type === 'events_api') {
      try {
        const event = normalize(body, identity)
        if (event) append(event)
      } catch {
        // No acknowledgement on write failure. A redelivery can try again.
        report('Could not store a Slack event. Check the event database.')
        return
      }
    }
    try {
      await ack()
    } catch {
      report('Could not acknowledge a Slack envelope.')
    }
  }
}

export async function createSlackConnector(
  settings: SlackSettings,
  append: Append,
  {
    fetchImpl = globalThis.fetch,
    report = console.error,
  }: { fetchImpl?: SlackFetch; report?: (message: string) => void } = {},
): Promise<Channel> {
  const identity = await checkInstallation(settings, fetchImpl)
  const socket = new SocketModeClient({
    appToken: settings.appToken,
    clientOptions: { ...apiOptions(fetchImpl), retryConfig: { retries: 2 } },
    // SDK errors can include connection URLs or the incoming payload.
    logger: {
      debug() {},
      info() {},
      warn() {},
      setName() {},
      setLevel() {},
      getLevel: () => LogLevel.ERROR,
      error: () => report('Slack Socket Mode connection error.'),
    },
  })
  const receive = receiver(identity, append, report)
  socket.on('slack_event', receive)
  return {
    async start() {
      try {
        await socket.start()
      } catch {
        throw new SetupError('Slack Socket Mode failed. Check SLACK_APP_TOKEN and the connection.')
      }
    },
    async stop() {
      socket.off('slack_event', receive)
      await socket.disconnect()
    },
  }
}
