import { Scribe, type Message, type RoomInfo, type TelegramClient } from '@piteser/telegram'

// Nothing in this executable signs in or talks to an actual Telegram client.
// The HTTP server, permission ledger, event stream and review protocol are real.
export function syntheticScribe() {
  const account = { id: '701', name: 'Ari Demo' }
  const rooms: RoomInfo[] = [
    { id: '202', type: 'private', name: 'Mali' },
    { id: '-303', type: 'group', name: 'Lunch club' },
    { id: '701', type: 'saved', name: 'Saved Messages' },
  ]
  function line(id: number, text: string, outgoing = false, eligible = outgoing): Message {
    return {
      id: String(id),
      text,
      sender: outgoing ? account.name : 'Mali',
      createdAt: Date.now() - (30 - id) * 60000,
      outgoing,
      eligible,
    }
  }
  const bytes = new TextEncoder().encode('Meet by the river at noon.')
  const downloads = new Map<string, Uint8Array>([['202/26', bytes]])
  const messages = new Map<string, Message[]>([
    [
      '202',
      [
        ...Array.from({ length: 16 }, (_, i) => line(i + 10, 'Trip idea ' + (i + 1))),
        {
          ...line(26, 'Shared from the hiking group', true, false),
          attachment: { name: 'walk.txt', type: 'text/plain', size: bytes.length },
        },
        line(27, 'Hi Mali! I can bring the maps tomorrow.', true),
        line(28, 'Can we meet by the river at noon?'),
      ],
    ],
    ['-303', [line(29, 'The new café is open.')]],
    ['701', []],
  ])
  const first = line(1, 'Our first trip was in May.')
  let notify: ((accountId: string, roomId: string) => void) | undefined
  let sequence = 30
  const client: TelegramClient = {
    account: async () => account,
    rooms: async (offset) => {
      // Simulate an intermediate page containing only unsupported room types.
      if (offset === 0) return { rooms: rooms.slice(0, 2), more: true, nextOffset: 103 }
      if (offset === 103) return { rooms: [], more: true, nextOffset: 207 }
      return { rooms: offset === 207 ? rooms.slice(2) : [], more: false }
    },
    room: async (id) => rooms.find((room) => room.id === id),
    history: async (room, before) => {
      if (before === '10') return { messages: [], next: '3' }
      if (before === '3') return { messages: [first] }
      return { messages: messages.get(room) ?? [], ...(room === '202' ? { next: '10' } : {}) }
    },
    message: async (room, id) =>
      id === first.id && room === '202'
        ? first
        : messages.get(room)?.find((value) => value.id === id),
    view: async () => {},
    download: async (room, id) => downloads.get(room + '/' + id) ?? new Uint8Array(),
    onActivity: (listener) => {
      notify = listener
    },
    send: async (room, text, _reply, file) => {
      if (text === 'Uncertain delivery') return { status: 'unknown' }
      if (text === 'Failed delivery') return { status: 'failed' }
      const message = line(sequence++, text, true)
      if (file) {
        message.attachment = { name: file.name, type: file.type, size: file.bytes.length }
        downloads.set(room + '/' + message.id, Uint8Array.from(file.bytes))
      }
      messages.get(room)?.push(message)
      notify?.(account.id, room)
      return { status: 'sent', messageId: message.id }
    },
    close: async () => {},
  }
  return new Scribe(client, { directory: ':memory:', key: 'synthetic' })
}
