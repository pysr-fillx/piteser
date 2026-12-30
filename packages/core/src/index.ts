export { SetupError } from './errors.ts'

// Connectors project provider payloads onto this allowlist. An event never
// carries an API token, download URL, raw envelope or executable command.
export type Attachment = Readonly<{
  ref: string
  name?: string
  type?: string
  size?: number
}>

// A provider may supply only a reference. Omit unknown metadata, preserving zero bytes.
export function attachment(
  ref: string,
  name?: string | null,
  type?: string,
  size?: number,
): Attachment {
  return {
    ref,
    ...(name && { name }),
    ...(type && { type }),
    ...(size !== undefined && { size }),
  }
}

export type Source = 'slack' | 'telegram' | 'timer' | 'manual'

export type InboundEvent = Readonly<{
  source: Source
  accountId: string
  eventId: string
  kind: 'dm' | 'mention' | 'timer' | 'manual'
  channelId: string
  threadId: string
  messageId: string
  senderId: string
  senderKind: 'owner' | 'human' | 'bot' | 'system'
  occurredAt: number | null
  text: string
  attachments: readonly Attachment[]
}>

export type Append = (event: InboundEvent) => 'stored' | 'duplicate'
type Rejection = 'ignored' | 'invalid'
export type Delivery = InboundEvent | Rejection
export type Outcome = ReturnType<Append> | Rejection
export type Ingest = (delivery: Delivery) => Outcome

// A failed write must reach the transport before it confirms delivery. Count
// only completed decisions and keep message content out of diagnostics.
export function createIngestor(append: Append) {
  const counts: Record<Outcome, number> = { stored: 0, duplicate: 0, ignored: 0, invalid: 0 }
  const ingest: Ingest = (delivery) => {
    const outcome = typeof delivery === 'string' ? delivery : append(delivery)
    counts[outcome]++
    return outcome
  }
  return {
    ingest,
    get counts() {
      return { ...counts }
    },
  }
}

export interface Connector {
  readonly source: Source
  start(ingest: Ingest): Promise<void>
  stop(): Promise<void>
}
