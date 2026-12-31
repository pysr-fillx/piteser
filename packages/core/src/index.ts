import type { AwsDetails, AwsKind } from './aws.ts'
import type { GitHubDetails, GitHubKind } from './github.ts'
import type { NotionDetails, NotionKind } from './notion.ts'
export { SetupError } from './errors.ts'

// The web app and downstream consumers use these normalized file fields.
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

export const sources = ['slack', 'telegram', 'github', 'aws', 'notion', 'timer', 'manual'] as const
export type Source = (typeof sources)[number]

// Display metadata never participates in routing or authorization.
export type Profile = Readonly<{
  id: string
  name?: string | undefined
  username?: string | undefined
}>

export function displayName(value?: string) {
  return value?.trim().replace(/\s+/g, ' ').slice(0, 128) || ''
}

export function displayProfile(id: string, name?: string, username?: string): Profile[] {
  const label = displayName(name)
  const handle = displayName(username).replace(/^@/, '')
  return label || handle
    ? [{ id, ...(label && { name: label }), ...(handle && { username: handle }) }]
    : []
}

export const textStyles = [
  'bold',
  'italic',
  'underline',
  'strike',
  'code',
  'pre',
  'quote',
  'spoiler',
  'tag',
  'link',
] as const
export type TextEntity = Readonly<{
  type: (typeof textStyles)[number]
  offset: number
  length: number
  url?: string | undefined
}>

export type InboundEvent = Readonly<{
  source: Source
  // Private provider JSON for the journal only. Local entries have no delivery.
  raw?: Readonly<Record<string, unknown>>
  accountId: string
  eventId: string
  kind: 'dm' | 'mention' | 'timer' | 'manual' | GitHubKind | AwsKind | NotionKind
  aws?: AwsDetails | undefined
  github?: GitHubDetails | undefined
  notion?: NotionDetails | undefined
  channelId: string
  threadId: string
  messageId: string
  senderId: string
  senderLabel?: string | undefined
  senderKind: 'owner' | 'human' | 'bot' | 'system'
  occurredAt: number | null
  text: string
  entities?: readonly TextEntity[] | undefined
  profiles?: readonly Profile[] | undefined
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

// Each connector gets its own namespace. Advance the stream after ingest
// has returned for all its deliveries, including all pages.
export interface Checkpoints {
  read(account: string, channel: string, stream: string): unknown
  write(account: string, channel: string, stream: string, value: unknown): void
}

export interface Connector {
  readonly source: Source
  start(ingest: Ingest, checkpoints: Checkpoints): Promise<void>
  stop(): Promise<void>
}
