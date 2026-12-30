import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { Client } from 'tdl'
import { Scribe, type WorkSignal } from '@piteser/telegram/personal'
import { NativeAccount } from '../packages/telegram/src/personal/native.ts'
import { defaults } from '../packages/telegram/src/personal/rules.ts'

test('TDLib new-message updates work after restart without a browser, edits and outgoing activity stay passive', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-tdlib-signals-'))
  const signals: WorkSignal[] = []
  const messages = new Map<number, object>()
  let bot = false
  const start = () => {
    const updates = new EventEmitter()
    const client = Object.assign(updates, {
      async close() {
        updates.removeAllListeners()
      },
      async invoke(cmd: { _: string; message_id?: number }) {
        switch (cmd._) {
          case 'getAuthorizationState':
            return { _: 'authorizationStateReady' }
          case 'getMe':
            return {
              id: 11,
              type: { _: 'userTypeRegular' },
              usernames: { active_usernames: ['Reviewer'] },
            }
          case 'getChats':
            return { chat_ids: [-31] }
          case 'loadChats':
            throw Object.assign(new Error(), { code: 404 })
          case 'getChat':
            return {
              id: -31,
              type: { _: 'chatTypeBasicGroup', basic_group_id: 31 },
              title: 'Reviewers',
            }
          case 'getBasicGroup':
            return { is_active: true, status: { _: 'chatMemberStatusMember' } }
          case 'getUser':
            return { first_name: 'Mira', type: { _: bot ? 'userTypeBot' : 'userTypeRegular' } }
          case 'getMessage':
            return messages.get(cmd.message_id!)
          default:
            throw new Error('Unexpected Telegram operation')
        }
      },
    })
    const service = new Scribe(new NativeAccount(client as unknown as Client), {
      directory,
      key: 'synthetic',
      now: () => 1000,
    })
    service.attachWork((signal) => {
      signals.push(signal)
      return { requestId: 1, workId: null }
    })
    async function deliver(id: number, changes: object = {}) {
      const message = {
        id,
        chat_id: -31,
        sender_id: { _: 'messageSenderUser', user_id: 12 },
        date: 2,
        edit_date: 0,
        is_outgoing: false,
        can_be_saved: true,
        content: {
          _: 'messageText',
          text: {
            text: '@reviewer Hello',
            entities: [{ offset: 0, length: 9, type: { _: 'textEntityTypeMention' } }],
          },
        },
        ...changes,
      }
      messages.set(id, message)
      client.emit('update', { _: 'updateNewMessage', message })
      await setImmediate()
    }
    return { service, client, deliver }
  }
  const first = start()
  t.after(async () => {
    await first.service.close()
    await rm(directory, { recursive: true, force: true })
  })
  const device = { session: 'sample', active: () => true }
  const target = { roomId: '-31', accountId: '11' }
  await first.service.request('GET /api/telegram-personal', undefined, device)
  const grant = await first.service.request(
    'POST /api/telegram-personal/access',
    { ...target, approve: true },
    device,
  )
  assert('room' in grant && grant.room.approved)
  await first.service.request(
    'POST /api/telegram-personal/rules',
    {
      ...target,
      accessVersion: grant.room.accessVersion,
      rules: { ...defaults, mode: 'propose' },
    },
    device,
  )
  await first.service.close()
  const second = start()
  t.after(() => second.service.close())
  await setImmediate()
  await second.deliver(12)
  assert.equal(signals[0]?.reason, 'mention')
  await second.deliver(13, {
    reply_to: { _: 'messageReplyToMessage', chat_id: -31, message_id: 12 },
  })
  assert.equal(signals[1]?.reason, 'reply')
  assert.equal(signals[1]?.parent, signals[0]?.key)
  await second.deliver(14, {
    content: {
      _: 'messageText',
      text: {
        text: '@someone',
        entities: [{ offset: 0, length: 8, type: { _: 'textEntityTypeMention' } }],
      },
    },
  })
  await second.deliver(15, { is_outgoing: true })
  await second.deliver(16, { forward_info: {} })
  await second.deliver(17, { can_be_saved: false })
  await second.deliver(18, { auto_delete_in: 10 })
  await second.deliver(19, { edit_date: 2 })
  await second.deliver(20, { via_bot_user_id: 2 })
  bot = true
  await second.deliver(21)
  second.client.emit('update', { _: 'updateMessageEdited', chat_id: -31, message_id: 12 })
  assert.equal(signals.length, 2)
  assert.doesNotMatch(JSON.stringify(signals), /reviewer|Mira|Hello/i)
})
