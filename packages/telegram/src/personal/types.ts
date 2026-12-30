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
}
export type Delivery = { status: 'sent' | 'failed' | 'unknown'; messageId?: string }

// This interface is the full extent of the account client's capabilities.
// No caller outside the native adapter can issue arbitrary TDLib operations.
export interface TelegramClient {
  account(): Promise<Account | undefined>
  rooms(
    offset: number,
    limit: number,
  ): Promise<{ rooms: RoomInfo[]; more: boolean; nextOffset?: number }>
  room(id: string): Promise<RoomInfo | undefined>
  history(roomId: string, before?: string): Promise<{ messages: Message[]; next?: string }>
  message(roomId: string, id: string): Promise<Message | undefined>
  view(roomId: string, ids: string[]): Promise<void>
  download?(roomId: string, messageId: string): Promise<Uint8Array>
  send(roomId: string, text: string, replyTo?: string, file?: TelegramFile): Promise<Delivery>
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

export type Room = RoomInfo & ({ approved: false } | { approved: true; accessVersion: string })
