import { Scribe, type RoomInfo, type Message } from '@piteser/telegram/personal'

// This client is only injected by the demo and offline browser simulations.
export function samplePersonal(
  now = Date.now(),
  setup?: (post: (room: string, text: string) => Promise<void>) => void,
) {
  const rooms: RoomInfo[] = [
    { id: '401', name: 'Saved Messages', type: 'saved' },
    { id: '-402', name: 'Design studio', type: 'group' },
    { id: '403', name: 'Mira Chen', type: 'private' },
    { id: '-404', name: 'Weekend rides', type: 'group' },
    { id: '405', name: 'Julian Park', type: 'private' },
    { id: '406', name: 'Leah Reed', type: 'private' },
  ]
  const threads = new Map<string, Message[]>()
  const uploads = new Map<string, Uint8Array>()
  let id = 1
  function add(room: string, sender: string, text: string, minutes: number) {
    const message: Message = {
      id: String(id++),
      contextEligible: true,
      sender,
      text,
      createdAt: now - minutes * 60000,
      outgoing: sender === 'You',
    }
    const current = threads.get(room) ?? []
    current.push(message)
    threads.set(room, current)
    return message
  }
  add('401', 'You', 'Try the new camera on the river trail.', 45)
  add('-402', 'Mira Chen', 'The print proofs arrived. Can we review them this afternoon?', 32)
  add('-402', 'You', 'I can make it at three. How do the colors look?', 25)
  add('-402', 'Julian Park', 'The blue is a little darker on paper. I’ll bring both versions.', 14)
  add('-402', 'Mira Chen', 'See you in the studio at three.', 2)
  add('403', 'Mira Chen', 'I saved a few of the cover sketches for you.', 30)
  add('-404', 'Leah Reed', 'Saturday at the park entrance?', 60)
  const client = new Scribe(
    {
      async account() {
        return { id: '401', name: 'Alex Morgan' }
      },
      async rooms(offset, limit) {
        return { rooms: rooms.slice(offset, offset + limit), more: rooms.length > offset + limit }
      },
      async room(room) {
        return rooms.find((item) => item.id === room)
      },
      async history(room, before) {
        return { messages: before ? [] : (threads.get(room) ?? []) }
      },
      async message(room, id) {
        return threads.get(room)?.find((item) => item.id === id)
      },
      async view() {},
      async send(room, text, _reply, file) {
        const sent: Message = add(room, 'You', text, 0)
        if (file) {
          sent.attachment = { name: file.name, type: file.type, size: file.bytes.length }
          uploads.set(sent.id, file.bytes)
        }
        return { status: 'sent', messageId: sent.id }
      },
      async download(_, id) {
        return uploads.get(id) ?? new Uint8Array()
      },
      async close() {
        uploads.clear()
        threads.clear()
      },
    },
    { directory: ':memory:', key: 'sample-telegram-personal', ...(setup && { now: () => now }) },
  )
  setup?.(async (room, text) => {
    const message = add(room, 'Mira Chen', text, 0)
    message.incoming = { mentioned: text.includes('@alex') }
    await client.receive('401', room, message.id)
  })
  return client
}
