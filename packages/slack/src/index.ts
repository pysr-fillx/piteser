import { LogLevel, SocketModeClient } from '@slack/socket-mode'
import type { Connector, Ingest } from '@piteser/core'
import { SetupError, type SlackSettings } from './config.ts'
import { normalize, type Identity } from './router.ts'
import { apiOptions, checkInstallation, type SlackFetch } from './installation.ts'

export { readSettings, type SlackSettings } from './config.ts'
export { checkInstallation, type SlackFetch }
export { normalize } from './router.ts'

type Envelope = { type: string; body: unknown; ack: () => Promise<void> }

export function receiver(identity: Identity, ingest: Ingest, report = console.error) {
  return async ({ type, body, ack }: Envelope) => {
    try {
      ingest(type === 'events_api' ? normalize(body, identity) : 'ignored')
    } catch {
      // No acknowledgement on write failure. A redelivery can try again.
      report('Could not store a Slack event. Check the event database.')
      return
    }
    try {
      await ack()
    } catch {
      report('Could not acknowledge a Slack envelope.')
    }
  }
}

export function createSlackConnector(
  settings: SlackSettings,
  {
    fetchImpl = globalThis.fetch,
    report = console.error,
  }: { fetchImpl?: SlackFetch; report?: (message: string) => void } = {},
): Connector {
  let startup: Promise<void> | undefined
  let socket: SocketModeClient | undefined
  let receive: ReturnType<typeof receiver> | undefined

  async function start(ingest: Ingest) {
    const identity = await checkInstallation(settings, fetchImpl)
    socket = new SocketModeClient({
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
    receive = receiver(identity, ingest, report)
    socket.on('slack_event', receive)
    try {
      await socket.start()
    } catch {
      throw new SetupError('Slack Socket Mode failed. Check SLACK_APP_TOKEN and the connection.')
    }
  }
  return {
    source: 'slack',
    start: (ingest) => (startup ??= start(ingest)),
    async stop() {
      await startup?.catch(() => {})
      if (receive) socket?.off('slack_event', receive)
      await socket?.disconnect()
    },
  }
}
