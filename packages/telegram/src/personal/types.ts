import type { Rules } from './rules.ts'
import type { Attachment } from './attachments.ts'
export type TelegramFile = Pick<Attachment, 'name' | 'type'> & { bytes: Uint8Array }
export type Account = { id: string; name: string }
export type RoomInfo = { id: string; name: string; type: 'private' | 'saved' | 'group' }
export type Message = {
  id: string
  text: string
  sender: string
  outgoing: boolean
  createdAt: number
  editedAt?: number
  attachment?: Attachment
  contextEligible?: true
  incoming?: { mentioned: boolean; replyTo?: string }
}
export type DisplayMessage = Message & { contextVersion?: string }
export type InboxEntry = {
  key: string
  accessVersion: string
  chat: string
  type: RoomInfo['type']
  sender: string
  text: string
  createdAt: number
}
export type PersonalAgent = (request: {
  provider: 'cod' | 'claudeo'
  task: 'ask' | 'draft'
  prompt: string
  messages: Pick<Message, 'text' | 'outgoing'>[]
  signal: AbortSignal
}) => Promise<string>
export type Delivery = { status: 'sent' | 'failed' | 'unknown'; messageId?: string }

// This interface is the full extent of the account client's capabilities.
// No caller outside the native adapter can issue arbitrary TDLib operations.
export interface TelegramClient {
  account(): Promise<Account | undefined>
  rooms(
    offset: number,
    limit: number,
    include?: (id: string) => boolean,
  ): Promise<{ rooms: RoomInfo[]; more: boolean; nextOffset?: number }>
  room(id: string): Promise<RoomInfo | undefined>
  history(
    roomId: string,
    before?: string,
    limit?: number,
  ): Promise<{ messages: Message[]; next?: string }>
  message(roomId: string, id: string): Promise<Message | undefined>
  view(roomId: string, ids: string[]): Promise<void>
  download?(roomId: string, messageId: string): Promise<Uint8Array>
  send(roomId: string, text: string, replyTo?: string, file?: TelegramFile): Promise<Delivery>
  onReady?(listener: () => void): void
  onIncoming?(listener: (accountId: string, roomId: string, messageId: string) => void): void
  onReset?(listener: () => void): void
  onActivity?(listener: (accountId: string, roomId: string) => void): void
  close(): Promise<void>
}

export class ScribeError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 415 | 503 | 504
  constructor(message: string, status: ScribeError['status'] = 409) {
    super(message)
    this.status = status
  }
}

export type Room = RoomInfo &
  ({ approved: false } | { approved: true; accessVersion: string; rules: Rules })
