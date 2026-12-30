export { SetupError } from './errors.ts'

// Connectors project provider payloads onto this allowlist. An event never
// carries an API token, download URL, raw envelope or executable command.
export type Attachment = Readonly<{
  ref: string
  name: string
  type: string
  size: number
}>

export type InboundEvent = Readonly<{
  source: 'slack' | 'telegram'
  accountId: string
  eventId: string
  kind: 'dm' | 'mention'
  channelId: string
  threadId: string
  messageId: string
  senderId: string
  senderKind: 'owner' | 'human' | 'bot'
  occurredAt: number | null
  text: string
  attachments: readonly Attachment[]
}>

// Both outcomes permit acknowledgement. A thrown write leaves delivery pending.
export type Append = (event: InboundEvent) => 'stored' | 'duplicate'

export interface Channel {
  start(): Promise<void>
  stop(): Promise<void>
}
