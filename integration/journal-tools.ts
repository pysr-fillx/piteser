import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { EventStore } from '../apps/bot/src/store.ts'
import { journalTools } from '../apps/bot/src/tools/journal.ts'

const signal = new AbortController().signal

for (const source of ['slack', 'telegram'] as const) {
  test(
    source + ' reads only visible text in the bound installation, chat and thread',
    async (t) => {
      const directory = await mkdtemp(join(tmpdir(), 'piteser-thread-'))
      t.after(() => rm(directory, { recursive: true, force: true }))
      const scope = { source, accountId: 'T1:A1', channelId: 'D1', threadId: '1.000001' }
      const tools = journalTools(directory, scope)
      const read = tools[0]!
      const search = tools[1]!
      assert.equal(read.definition.name, source + '_read_thread')
      assert.deepEqual(search.definition.resource, {
        connection: { integration: source, id: 'T1:A1' },
        id: 'D1/1.000001',
      })
      // A missing journal is a failure. A successful search with no hits is empty.
      await assert.rejects(read.prepare({})(signal))
      const store = new EventStore(directory)
      const message = {
        ...scope,
        senderKind: 'owner',
        senderId: 'private',
        kind: 'dm',
        messageId: '10',
        eventId: '10',
        occurredAt: 10,
        text: 'Build 100%',
        raw: { metadata: 'provider-only' },
        profiles: [{ id: 'private', username: 'profile-only' }],
        attachments: [{ ref: 'private-file' }],
      } as const
      try {
        store.append(message)
        store.append({ ...message, eventId: '20', text: 'password=hide-me', occurredAt: 20 })
        store.append({
          ...message,
          eventId: '30',
          text: 'x'.repeat(502) + 'outside',
          occurredAt: 30,
        })
        store.append({ ...message, eventId: '40', text: 'first', occurredAt: 1 })
        for (const [i, conflict] of (
          [
            { accountId: 'other' },
            { channelId: 'other' },
            { threadId: 'other' },
            { source: source === 'slack' ? 'telegram' : 'slack' },
          ] as const
        ).entries())
          store.append({ ...message, ...conflict, eventId: 'other' + i, text: 'unrelated' })

        scope.threadId = 'other'
        const match = { seq: 1, messageId: '10', sender: 'owner', at: 10, text: 'Build 100%' }
        assert.deepEqual(await search.prepare({ query: 'bUILD' })(signal), {
          messages: [match],
          truncated: false,
        })
        assert.deepEqual(await search.prepare({ query: '%' })(signal), {
          messages: [match],
          truncated: false,
        })
        for (const query of [
          'hide-me',
          'outside',
          'unrelated',
          'other',
          'private-file',
          'provider-only',
          'profile-only',
        ])
          assert.deepEqual(await search.prepare({ query })(signal), {
            messages: [],
            truncated: false,
          })
        const page = await read.prepare({})(signal)
        assert.deepEqual(page, {
          messages: [
            { ...match, seq: 4, at: 1, text: 'first' },
            match,
            { ...match, seq: 2, at: 20, text: '[redacted]' },
            { ...match, seq: 3, at: 30, text: 'x'.repeat(500) + '…' },
          ],
          truncated: false,
        })
        for (let i = 0; i < 20; i++) {
          store.append({ ...message, eventId: 'own' + i, text: 'item' + i, occurredAt: 100 })
          store.append({
            ...message,
            eventId: 'other-thread' + i,
            threadId: 'other',
            text: 'item',
            occurredAt: 200,
          })
        }
        assert.deepEqual(await search.prepare({ query: 'item' })(signal), {
          truncated: true,
          messages: Array.from({ length: 10 }, (_, i) => ({
            ...match,
            seq: 29 + i * 2,
            at: 100,
            text: 'item' + (10 + i),
          })),
        })
      } finally {
        store.close()
      }
      assert.throws(() => read.prepare({ threadId: 'other' }))
      assert.throws(() => search.prepare({ query: 'x', accountId: 'other' }))
      assert.throws(() => search.prepare({ query: ' ' }))
      assert.throws(() => journalTools(directory, { ...scope, channelId: 'a/b' }))
      await assert.rejects(read.prepare({})(AbortSignal.abort()), { name: 'AbortError' })
    },
  )
}
