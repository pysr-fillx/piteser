import assert from 'node:assert/strict'
import { EventStore } from '../../apps/bot/src/store.ts'
import { messagesApi } from '../../apps/web/server/app.ts'
import { snapshot } from '../../apps/web/contract.ts'
import { labels, seedJournal } from '../../demo/journal.ts'
import { scenario } from '../harness.ts'

export default scenario('grouping', async (sim) => {
  const app = messagesApi(sim.directory, labels)
  const get = (path: string) =>
    app.request('http://127.0.0.1:4173/api/' + path, {
      headers: { 'x-piteser': 'messages' },
    })
  async function read(path: string) {
    const response = await get(path)
    assert.equal(response.status, 200, path)
    const page = snapshot.parse(await response.json())
    sim.step(path, [page.messages.map((m) => [m.seq, m.replyCount]), page.next, page.totals])
    return page
  }
  const slack = 'slack?group=conversation'
  const telegram = 'telegram?group=conversation'
  assert.equal((await read(telegram)).ready, false)
  await seedJournal(sim.directory, sim.now())
  const chats = await read(telegram)
  assert.deepEqual(
    chats.messages.map((m) => m.threadId),
    ['main', '7'],
  )
  const topic = chats.messages[1]!
  const privateChat = chats.messages[0]!
  const topicDay = await read('telegram?group=day&room=' + topic.seq)
  assert.deepEqual(
    topicDay.messages.map((m) => m.threadId),
    ['7', '7'],
  )
  const topicFiles = await read('telegram?group=content&content=photos&room=' + topic.seq)
  assert.deepEqual(topicFiles.totals, { all: 2, messages: 1, photos: 1, documents: 0 })
  assert.deepEqual(
    topicFiles.messages.map((m) => m.messageId),
    ['2'],
  )
  assert.deepEqual(
    (await read(telegram + '&room=' + topic.seq)).messages.map((m) => m.messageId),
    ['2', '1'],
  )
  assert.equal((await read(telegram + '&range=1h')).messages.length, 1)
  assert.equal((await read(slack + '&room=' + topic.seq)).messages.length, 0)
  const rooms = await read(slack)
  assert.equal((await read('telegram?group=day&room=' + rooms.messages[0]!.seq)).messages.length, 0)
  assert.deepEqual(
    rooms.messages.map((m) => m.channelId),
    ['CDESIGN', 'DDM', 'CPRODUCT', 'CENGINEERING', 'CLAUNCH'],
  )
  const design = slack + '&room=' + rooms.messages[0]!.seq
  const designDay = await read('slack?group=day&room=' + rooms.messages[0]!.seq)
  assert.equal(designDay.messages.length, 30)
  assert.ok(designDay.messages.every((m) => m.channelId === 'CDESIGN'))
  const designFiles = await read('slack?group=content&room=' + rooms.messages[0]!.seq)
  assert.deepEqual(designFiles.totals, { all: 44, messages: 33, photos: 11, documents: 0 })
  assert.equal((await read('slack?group=day&room=' + topic.seq)).messages.length, 0)
  const parent = (await read(design)).messages.find((m) => m.replyCount === 2)!
  assert.equal(parent.threadId, parent.messageId)
  const replies = (await read(design + '&thread=' + parent.threadId)).messages
  assert.deepEqual(
    replies.map((m) => m.eventId),
    ['EvSample360', 'EvSample354', 'EvSample342'],
  )
  assert.equal((await read(design + '&q=mockups&range=1h')).messages[0]?.replyCount, 1)
  assert.equal((await read(slack + '&kind=dm')).messages.length, 1)
  const dm = slack + '&room=' + rooms.messages[1]!.seq
  const first = await read(dm)
  const older = await read(dm + '&before=' + first.next)
  assert.equal(new Set([...first.messages, ...older.messages].map((m) => m.seq)).size, 60)
  const media = 'slack?group=content'
  const files = await read(media + '&content=documents')
  assert.deepEqual(files.totals, { all: 360, messages: 316, photos: 11, documents: 33 })
  assert.equal(files.messages.length, 30)
  assert.equal((await read(media + '&content=documents&before=' + files.next)).messages.length, 3)
  assert.equal((await read(media + '&content=photos&q=png')).messages.length, 11)
  assert.deepEqual((await read('telegram?group=content')).totals, {
    all: 5,
    messages: 3,
    photos: 1,
    documents: 1,
  })
  const store = new EventStore(sim.directory)
  try {
    // Keep the same channel, timestamp and thread across two installations.
    const root = { ...parent, attachments: [] }
    store.append({ ...root, accountId: 'TOTHER:ATEST', eventId: 'outside' })
    store.append({ ...privateChat, accountId: '14', eventId: 'other-bot', attachments: [] })
    store.append({
      ...privateChat,
      eventId: 'mixed',
      attachments: [
        { ref: 'img', name: 'Scan.JPEG' },
        { ref: 'file', type: 'application/pdf' },
      ],
    })
    assert.equal((await read(design + '&thread=' + parent.threadId)).messages.length, 3)
    const main = await read(telegram + '&room=' + privateChat.seq)
    assert.equal(main.messages.length, 4)
    assert.ok(
      main.messages.every((m) => m.accountId === privateChat.accountId && m.threadId === 'main'),
    )
    const mainDay = await read('telegram?group=day&room=' + privateChat.seq)
    assert.equal(mainDay.messages.length, 4)
    assert.ok(mainDay.messages.every((m) => m.accountId === privateChat.accountId))
    const mixed = await read('telegram?group=content&content=photos&q=scan')
    assert.deepEqual(mixed.totals, { all: 1, messages: 0, photos: 1, documents: 1 })
    assert.equal(mixed.messages[0]?.eventId, 'mixed')
    // More than a page of conversations, many with identical timestamps.
    for (let i = 0; i < 35; i++)
      store.append({ ...root, channelId: 'CROOM' + i, eventId: 'extra' + i })
    const page = await read(slack)
    const rest = await read(slack + '&before=' + page.next)
    const all = [...page.messages, ...rest.messages]
    assert.equal(all.length, 41)
    assert.equal(new Set(all.map((m) => m.accountId + '/' + m.channelId)).size, 41)
    assert.equal(rest.next, null)
    await sim.advance(sim.choose([10, 50, 80]))
    store.append({
      ...root,
      eventId: 'later',
      messageId: '1.000000',
      threadId: '1.000000',
      occurredAt: 1000,
    })
    const delayed = await read(design + '&thread=1.000000')
    assert.equal(delayed.messages[0]?.eventId, 'later')
  } finally {
    store.close()
  }
  for (const path of [
    'manual?group=day',
    'timer?group=day&room=1',
    'telegram?room=1',
    'all?group=conversation',
    slack + '&thread=1.123',
    telegram + '&room=1&thread=1.123',
    'slack?content=photos',
    'slack?group=content&content=invalid',
  ]) {
    assert.equal((await get(path)).status, 400)
  }
})
