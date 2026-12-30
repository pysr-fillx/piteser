import { LogLevel, SocketModeClient } from '@slack/socket-mode'
import type { Connector, InboundEvent, Ingest } from '@piteser/core'
import { SetupError, type SlackSettings } from './config.ts'
import { normalize, type Identity } from './router.ts'
import { apiOptions, checkInstallation, type SlackFetch } from './installation.ts'
import { createSlackReplies, type OwnerInvestigation } from './replies.ts'

export { readSettings, type SlackSettings } from './config.ts'
export { checkInstallation, type SlackFetch }
export { normalize } from './router.ts'

type Envelope = { type: string; body: unknown; ack: () => Promise<void> }

export function receiver(
  identity: Identity,
  ingest: Ingest,
  report = console.error,
  onStored?: (event: InboundEvent) => void,
) {
  return async ({ type, body, ack }: Envelope) => {
    let stored: InboundEvent | undefined
    try {
      const delivery = type === 'events_api' ? normalize(body, identity) : 'ignored'
      if (ingest(delivery) === 'stored' && typeof delivery !== 'string') stored = delivery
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
    // A lost acknowledgement can cause a redelivery, but only the first
    // successful insert may start a reply. Never hold the socket for an agent.
    if (stored) onStored?.(stored)
  }
}

export function createSlackConnector(
  settings: SlackSettings,
  {
    fetchImpl = globalThis.fetch,
    report = console.error,
    investigateOwner,
  }: {
    fetchImpl?: SlackFetch
    report?: (message: string) => void
    investigateOwner?: OwnerInvestigation | undefined
  } = {},
) {
  let startup: Promise<void> | undefined
  let socket: SocketModeClient | undefined
  let receive: ReturnType<typeof receiver> | undefined
  let replies: ReturnType<typeof createSlackReplies>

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
    replies = createSlackReplies(settings, identity, { fetchImpl, report, investigateOwner })
    receive = receiver(identity, ingest, report, replies?.enqueue)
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
      await Promise.all([replies?.stop(), socket?.disconnect()])
    },
  } satisfies Connector
}
