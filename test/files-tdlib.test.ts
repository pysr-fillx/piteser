import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { Client } from 'tdl'
import { NativeAccount } from '../packages/telegram/src/native.ts'

type Query = { _: string; [key: string]: unknown }
const bytes = Buffer.from('Hello!')
const name = 'journal.txt'
const document = {
  _: 'messageDocument',
  document: { file_name: name, mime_type: 'text/plain', document: { id: 230, size: bytes.length } },
  caption: { text: 'private' },
}
const photo = {
  _: 'messagePhoto',
  photo: { sizes: [{ photo: { id: 123, size: 30 } }, { photo: { id: 124, size: 60 } }] },
  caption: { text: '' },
}
const msg = (id: number, content: object, extra: object = {}) => ({
  id,
  content,
  chat_id: 77,
  sender_id: { _: 'messageSenderUser', user_id: 123 },
  is_outgoing: true,
  can_be_saved: true,
  date: 10,
  edit_date: 0,
  ...extra,
})
const client = async (invoke: (q: Query) => unknown) => {
  const events = new EventEmitter()
  const calls: Query[] = []
  const raw = Object.assign(events, {
    async invoke(q: Query) {
      calls.push(q)
      if (q._ === 'getAuthorizationState') return { _: 'authorizationStateReady' }
      if (q._ === 'getMe') return { id: 123, type: { _: 'userTypeRegular' }, first_name: 'Owner' }
      return invoke(q)
    },
    async close() {},
  })
  const account = new NativeAccount(raw as unknown as Client, 1000)
  await account.account()
  return { account, calls, update: (event: object) => events.emit('update', event) }
}

test('Scribe history lists only permitted photo and document metadata, downloads by verified message and clears TDLib cache', async (t) => {
  const { calls, account } = await client((query) => {
    switch (query._) {
      case 'getChatHistory':
        return {
          messages: [
            msg(10, photo),
            msg(9, document),
            msg(8, document, { can_be_saved: false }),
            msg(7, document, { self_destruct_type: {} }),
            msg(6, document, { auto_delete_in: 55 }),
            msg(5, { ...photo, has_spoiler: true }),
            msg(4, { ...photo, is_secret: true }),
            msg(3, { ...document, document: { ...document.document, file_name: 'secret.exe' } }),
          ],
        }
      case 'getMessage':
        return msg(9, document)
      case 'downloadFile':
        return {
          id: 230,
          size: bytes.length,
          local: { is_downloading_completed: true, path: 'never-open-this-path' },
        }
      case 'readFilePart':
        return { data: bytes.toString('base64') }
      case 'deleteFile':
        return {}
      default:
        assert.fail(query._)
    }
  })
  t.after(() => account.close())
  const history = await account.history('77')
  assert.equal(history.messages.length, 2)
  assert.deepEqual(history.messages[0]!.attachment, {
    name,
    size: bytes.length,
    type: 'text/plain',
  })
  assert.deepEqual(history.messages[1]!.attachment, {
    name: 'photo.jpg',
    size: 60,
    type: 'image/jpeg',
  })
  assert.ok(history.messages.every((message) => !message.eligible))
  assert.doesNotMatch(JSON.stringify(history), /230|never-open-this-path|123|secret.exe/)
  assert.ok(!calls.some((q) => q._ === 'downloadFile'))
  await assert.rejects(account.download('88', '9'))
  await assert.rejects(account.download('77', '10'))
  assert.deepEqual(await account.download('77', '9'), bytes)
  assert.deepEqual(calls.slice(-3), [
    {
      _: 'downloadFile',
      file_id: 230,
      priority: 10,
      offset: 0,
      limit: bytes.length,
      synchronous: true,
    },
    { _: 'readFilePart', file_id: 230, offset: 0, count: bytes.length },
    { _: 'deleteFile', file_id: 230 },
  ])
})

test('an incomplete or substituted TDLib download is discarded, cancelled and cleared', async (t) => {
  const { account, calls } = await client((query) => {
    if (query._ === 'getMessage') return msg(9, document)
    if (query._ === 'downloadFile')
      return { id: 230, size: bytes.length + 1, local: { is_downloading_completed: true } }
    if (query._ === 'cancelDownloadFile' || query._ === 'deleteFile') return {}
    assert.fail(query._)
  })
  t.after(() => account.close())
  await assert.rejects(account.download('77', '9'), { status: 409 })
  assert.deepEqual(
    calls.slice(-2).map((q) => q._),
    ['cancelDownloadFile', 'deleteFile'],
  )
  assert.equal(
    calls.some((q) => q._ === 'readFilePart'),
    false,
  )
})

test(
  'TDLib sends the exact generated document, target and caption, without reading any update-supplied path or URL',
  { timeout: 5000 },
  async (t) => {
    const started = Promise.withResolvers<Query>()
    const generated = Promise.withResolvers<void>()
    const { account, calls, update } = await client((query) => {
      if (query._ === 'sendMessage') {
        started.resolve(query)
        return msg(300, document, { sending_state: { _: 'messageSendingStatePending' } })
      }
      if (query._ === 'finishFileGeneration') {
        if (query.generation_id === '222') generated.resolve()
        return {}
      }
      if (query._ === 'writeGeneratedFilePart') return {}
      assert.fail(query._)
    })
    t.after(() => account.close())
    const sending = account.send('77', '  caption  ', '9', { name, type: 'text/plain', bytes })
    const request = await started.promise
    const content = request.input_message_content as {
      document: { document: { conversion: string } }
    }
    const conversion = content.document.document.conversion
    assert.deepEqual(request, {
      _: 'sendMessage',
      chat_id: 77,
      reply_to: { _: 'inputMessageReplyToMessage', message_id: 9 },
      input_message_content: {
        _: 'inputMessageDocument',
        caption: { _: 'formattedText', text: '  caption  ', entities: [] },
        document: {
          _: 'inputDocument',
          disable_content_type_detection: true,
          document: {
            _: 'inputFileGenerated',
            original_path: name,
            expected_size: bytes.length,
            conversion,
          },
        },
      },
    })
    update({
      _: 'updateFileGenerationStart',
      generation_id: '111',
      conversion: '#url#',
      original_path: 'https://invalid.invalid/',
    })
    update({
      _: 'updateFileGenerationStart',
      generation_id: '222',
      conversion,
      original_path: name,
      destination_path: '/never/open/this/path',
    })
    await generated.promise
    assert.deepEqual(
      calls.filter((q) => q._ === 'writeGeneratedFilePart'),
      [
        {
          _: 'writeGeneratedFilePart',
          generation_id: '222',
          offset: 0,
          data: bytes.toString('base64'),
        },
      ],
    )
    assert.ok(
      calls.some((q) => q._ === 'finishFileGeneration' && q.generation_id === '111' && q.error),
    )
    update({ _: 'updateMessageSendSucceeded', old_message_id: 300, message: msg(400, document) })
    assert.deepEqual(await sending, { status: 'sent', messageId: '400' })
    update({
      _: 'updateFileGenerationStart',
      generation_id: '333',
      conversion,
      original_path: name,
    })
    assert.ok(
      calls.some((q) => q._ === 'finishFileGeneration' && q.generation_id === '333' && q.error),
    )
  },
)
