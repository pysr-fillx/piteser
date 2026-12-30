import assert from 'node:assert/strict'
import { createIngestor, type InboundEvent } from '@piteser/core'
import { test } from 'node:test'
import type { Document, PhotoSize } from '@grammyjs/types'
import { createTelegramConnector, normalize } from '@piteser/telegram'
import { EventStore } from '../apps/bot/src/store.ts'
import { settings, telegramApi, update } from '../demo/telegram.ts'

const document = { file_id: 'doc', file_unique_id: 'unique-doc' } satisfies Document
const photo = {
  file_id: 'photo',
  file_unique_id: 'unique-photo',
  width: 800,
  height: 600,
} satisfies PhotoSize

test('Telegram retains owner messages even when the Bot API omits file metadata', async () => {
  const batch = [
    update(101, { text: 'before' }),
    update(102, {
      document: { ...document, file_name: 'note', file_size: 0 },
      caption: 'empty file',
    }),
    update(103, { document: { ...document, file_size: 3 }, caption: 'no name' }),
    update(104, { document: { ...document, file_name: 'notes.txt', mime_type: 'text/plain' } }),
    update(105, { document }),
    update(106, {
      caption: 'no size',
      photo: [photo, { ...photo, file_id: 'small', width: 50, height: 50, file_size: 123 }],
    }),
    update(107, { text: 'after' }),
  ]
  const store = new EventStore(':memory:')
  const events: InboundEvent[] = []
  const next = Promise.withResolvers<number>()
  const sink = createIngestor((event) => {
    events.push(event)
    return store.append(event)
  })
  const { fetchImpl, offsets } = telegramApi((offset, attempt) => {
    if (attempt === 1) return Response.json({ ok: true, result: batch })
    next.resolve(offset)
  })
  const channel = createTelegramConnector(settings, {
    fetchImpl,
    report: (message) => next.reject(new Error(message)),
  })
  try {
    await channel.start(sink.ingest)
    assert.equal(await next.promise, 108)
    assert.deepEqual(offsets, [0, 108])
    assert.deepEqual(sink.counts, { stored: 7, duplicate: 0, ignored: 0, invalid: 0 })
    assert.deepEqual(
      events.map(({ eventId, text, attachments }) => [eventId, text, attachments]),
      [
        ['101', 'before', []],
        ['102', 'empty file', [{ ref: 'doc', name: 'note', size: 0 }]],
        ['103', 'no name', [{ ref: 'doc', size: 3 }]],
        ['104', '', [{ ref: 'doc', name: 'notes.txt', type: 'text/plain' }]],
        ['105', '', [{ ref: 'doc' }]],
        ['106', 'no size', [{ ref: 'photo', name: 'photo.jpg', type: 'image/jpeg' }]],
        ['107', 'after', []],
      ],
    )
  } finally {
    await channel.stop()
    store.close()
  }
})

test('Telegram filters unrelated deliveries and identifies malformed owner messages', () => {
  for (const fields of [
    { from: { id: 9, is_bot: false } },
    { from: { id: 7, is_bot: true } },
    { chat: { id: -5, type: 'group' } },
    { chat: { id: 9, type: 'private' } },
    { forward_origin: { type: 'user' } },
    { forward_from: { id: 8 } },
    { forward_from_chat: {} },
    { forward_date: 10 },
    { sender_chat: {} },
    { via_bot: {} },
    { has_protected_content: true },
    { has_media_spoiler: true },
    { business_connection_id: 'other' },
  ]) {
    assert.equal(normalize(8, 7, update(1, { document, text: 'private', ...fields })), 'ignored')
  }
  assert.equal(normalize(8, 7, { update_id: 2 }), 'ignored')
  for (const fields of [
    { from: undefined },
    { message_id: undefined },
    { text: false },
    { document: { file_name: 'no id' } },
    { photo: [{ file_id: '' }] },
  ])
    assert.equal(normalize(8, 7, update(3, fields)), 'invalid')
})
