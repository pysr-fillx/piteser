import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { Client } from 'tdl'
import { NativeAccount } from '../packages/telegram/src/native.ts'
import { nativeVersion } from '../packages/telegram/src/runtime.ts'

const personal = {
  id: 32,
  first_name: 'Account',
  last_name: 'Owner',
  type: { _: 'userTypeRegular' },
}
const privateChat = (id: number) => ({
  id,
  title: 'Chat ' + id,
  type: { _: 'chatTypePrivate', user_id: id },
})
const msg = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  chat_id: 71,
  sender_id: { _: 'messageSenderUser', user_id: 32 },
  is_outgoing: true,
  can_be_saved: true,
  media_album_id: '0',
  date: 200,
  edit_date: 0,
  content: { _: 'messageText', text: { text: 'Message ' + id } },
  ...extra,
})
type Query = { _: string; [key: string]: unknown }
function fake(invoke: (query: Query) => unknown, timeout = 500) {
  const client = new EventEmitter()
  const calls: Query[] = []
  let closed = false
  const td = Object.assign(client, {
    async invoke(query: Query) {
      calls.push(query)
      if (query._ === 'getAuthorizationState') return { _: 'authorizationStateReady' }
      if (query._ === 'getMe') return personal
      return invoke(query)
    },
    async close() {
      closed = true
    },
  })
  const native = new NativeAccount(td as unknown as Client, timeout)
  return {
    native,
    calls,
    closed: () => closed,
    update: (event: object) => client.emit('update', event),
  }
}

test('the native binding loads offline with no client and noninteractive CLI login never asks for secrets', async () => {
  assert.equal(await nativeVersion(), '1.8.72')
  assert.throws(
    () =>
      execFileSync(process.execPath, ['src/main.js', '--telegram-login'], {
        env: {},
        stdio: 'pipe',
        timeout: 5000,
      }),
    (error: unknown) => {
      assert.ok(error && typeof error === 'object' && 'stderr' in error)
      assert.match(String(error.stderr), /interactive local terminal/)
      return true
    },
  )
})

test('TDLib discovery handles short batches and unsupported rooms without skipping the next raw cursor', async () => {
  let loaded = 0
  const { native, calls } = fake((query) => {
    switch (query._) {
      case 'getChats':
        return { chat_ids: [32, 11, 12, 13, 14, 15, 16, 17, 18, 19].slice(0, loaded) }
      case 'loadChats':
        if (loaded === 10) throw { code: 404 }
        loaded += 2
        return {}
      case 'getChat': {
        const id = Number(query.chat_id)
        if (id === 11) return { ...privateChat(id), type: { _: 'chatTypeSecret' } }
        if (id === 12)
          return { ...privateChat(id), type: { _: 'chatTypeSupergroup', is_channel: true } }
        if (id === 13)
          return { ...privateChat(id), type: { _: 'chatTypeSupergroup', supergroup_id: 13 } }
        if (id === 14)
          return { ...privateChat(id), type: { _: 'chatTypeBasicGroup', basic_group_id: 14 } }
        if (id === 15) return { ...privateChat(id), block_list: { _: 'blockListMain' } }
        if (id === 16) return { ...privateChat(id), has_protected_content: true }
        return privateChat(id)
      }
      case 'getBasicGroup':
        return { is_active: true, status: { _: 'chatMemberStatusMember' } }
      case 'getSupergroup':
        return { is_forum: true, status: { _: 'chatMemberStatusMember' } }
      case 'getUser':
        return query.user_id === 17 ? { type: { _: 'userTypeBot' } } : personal
      default:
        assert.fail('Discovery never requests history')
    }
  })
  await native.account()
  const first = await native.rooms(0, 4)
  assert.deepEqual(first, {
    rooms: [{ id: '32', type: 'saved', name: 'Saved Messages' }],
    more: true,
    nextOffset: 4,
  })
  const second = await native.rooms(first.nextOffset!, 4)
  assert.deepEqual(second, {
    rooms: [{ id: '14', type: 'group', name: 'Chat 14' }],
    more: true,
    nextOffset: 8,
  })
  const third = await native.rooms(second.nextOffset!, 4)
  assert.deepEqual(
    third.rooms.map((r) => r.id),
    ['18', '19'],
  )
  assert.equal(third.more, false)
  assert.ok(calls.filter((q) => q._ === 'loadChats').length <= 7)
  await native.close()
})

test('history is chronological, uses exclusive paging, excludes ephemeral messages and limits style to original account text', async () => {
  const excluded = [
    { forward_info: {} },
    { import_info: {} },
    { reply_to: { quote: {} } },
    { via_bot_user_id: 8 },
    { sender_business_bot_user_id: 20 },
    { guest_bot_caller_id: {} },
    { is_from_offline: true },
    { author_signature: 'Moderator' },
    { can_be_saved: false },
    { is_outgoing: false },
    { sender_id: { _: 'messageSenderUser', user_id: 71 } },
    { sender_id: { _: 'messageSenderChat', chat_id: -177 } },
  ]
  const privateRows = excluded.map((e, i) => msg(30 - i, e))
  let pages = 0
  const { native, calls } = fake((query) => {
    if (query._ === 'getChatHistory') {
      pages++
      if (pages === 2) return { messages: [msg(19)] }
      if (pages === 3) return { messages: [msg(19), msg(18)] }
      if (pages === 4) return { messages: [] }
      return {
        messages: [
          msg(40, { self_destruct_type: {} }),
          msg(39, { auto_delete_in: 20 }),
          msg(38, { is_channel_post: true }),
          msg(37, { content: { _: 'messagePhoto' } }),
          msg(36, { chat_id: 999 }),
          msg(35),
          ...privateRows,
        ],
      }
    }
    if (query._ === 'getUser') return { first_name: 'Pat', last_name: '' }
    if (query._ === 'viewMessages') return {}
    assert.fail('Unexpected operation')
  })
  await native.account()
  const page = await native.history('71')
  assert.deepEqual(
    page.messages.filter((m) => m.eligible).map((m) => m.id),
    ['35'],
  )
  assert.equal(page.messages.length, excluded.length + 1)
  assert.equal(page.messages.at(-1)?.sender, 'You')
  assert.equal(page.messages[1]?.sender, 'Pat')
  assert.equal(page.next, '19')
  const older = await native.history('71', page.next)
  assert.deepEqual(
    older.messages.map((m) => m.id),
    ['18'],
  )
  assert.equal(older.next, '18')
  assert.deepEqual(await native.history('71', '18'), { messages: [] })
  assert.equal(calls.filter((call) => call._ === 'viewMessages').length, 0)
  await native.view('71', ['19', '20'])
  assert.deepEqual(calls.at(-1), {
    _: 'viewMessages',
    chat_id: 71,
    message_ids: [19, 20],
    source: { _: 'messageSourceChatHistory' },
    force_read: true,
  })
  await native.close()
})

test('only the matching send update confirms a pending result, including early updates and explicit failures', async () => {
  for (const order of ['before', 'after', 'failed', 'timeout', 'close'] as const) {
    const submitted = Promise.withResolvers<void>()
    const finish = () =>
      update({
        _: order === 'failed' ? 'updateMessageSendFailed' : 'updateMessageSendSucceeded',
        old_message_id: 8,
        message: msg(87),
      })
    const { native, calls, update } = fake(
      (query) => {
        assert.equal(query._, 'sendMessage')
        submitted.resolve()
        if (order === 'before') finish()
        return msg(8, { sending_state: { _: 'messageSendingStatePending' } })
      },
      order === 'timeout' ? 20 : 300,
    )
    await native.account()
    const result = native.send('71', 'Exact reply', '38')
    await submitted.promise
    await new Promise<void>((resolve) => setImmediate(resolve))
    update({
      _: 'updateMessageSendSucceeded',
      old_message_id: 8,
      message: msg(101, { chat_id: 222 }),
    })
    update({ _: 'updateMessageSendSucceeded', old_message_id: 7, message: msg(102) })
    if (order === 'after' || order === 'failed') finish()
    if (order === 'close') await native.close()
    assert.deepEqual(
      await result,
      order === 'before' || order === 'after'
        ? { status: 'sent', messageId: '87' }
        : { status: order === 'failed' ? 'failed' : 'unknown' },
    )
    const outgoing = calls.filter((q) => q._ === 'sendMessage')
    assert.deepEqual(outgoing, [
      {
        _: 'sendMessage',
        chat_id: 71,
        reply_to: { _: 'inputMessageReplyToMessage', message_id: 38 },
        input_message_content: {
          _: 'inputMessageText',
          text: { _: 'formattedText', text: 'Exact reply', entities: [] },
          link_preview_options: { _: 'linkPreviewOptions', is_disabled: true },
          clear_draft: false,
        },
      },
    ])
    if (order !== 'close') await native.close()
  }
})

test('native events carry account and room coordinates only until the manager checks its grant', async () => {
  const { native, update, closed } = fake(() => assert.fail('No transport operations'))
  await native.account()
  const events: string[][] = []
  native.onActivity((...ids) => events.push(ids))
  let resets = 0
  native.onReset(() => resets++)
  update({ _: 'updateNewMessage', message: msg(410) })
  update({ _: 'updateNewMessage', message: msg(411, { is_outgoing: false }) })
  update({
    _: 'updateAuthorizationState',
    authorization_state: { _: 'authorizationStateLoggingOut' },
  })
  update({ _: 'updateNewMessage', message: msg(412, { is_outgoing: false }) })
  assert.deepEqual(events, [['32', '71']])
  assert.equal(resets, 1)
  await native.close()
  assert.equal(closed(), true)
})
