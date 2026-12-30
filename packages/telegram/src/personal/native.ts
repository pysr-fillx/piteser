/// <reference types="@prebuilt-tdlib/types" />
import type { Client } from 'tdl'
import type * as Td from 'tdlib-types'
import { media, TelegramFiles } from './files.ts'
import {
  ScribeError,
  type Account,
  type Delivery,
  type Message,
  type RoomInfo,
  type TelegramClient,
  type TelegramFile,
} from './types.ts'

export async function bounded<T>(request: Promise<T>, timeout = 15000) {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new ScribeError('Telegram did not reply in time.', 504)),
          timeout,
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

function person(user: Td.user) {
  return [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Telegram user'
}

function supported(m: Td.message, chatId: string) {
  return (
    String(m.chat_id) === chatId &&
    m.id > 0 &&
    !m.self_destruct_type &&
    !m.self_destruct_in &&
    !m.auto_delete_in &&
    !m.sending_state &&
    !m.scheduling_state &&
    !m.is_channel_post &&
    !m.restriction_info
  )
}

function member(status: Td.ChatMemberStatus) {
  return (
    status._ === 'chatMemberStatusMember' ||
    status._ === 'chatMemberStatusAdministrator' ||
    ((status._ === 'chatMemberStatusCreator' || status._ === 'chatMemberStatusRestricted') &&
      status.is_member)
  )
}

export class NativeAccount implements TelegramClient {
  private readonly client: Client
  private readonly timeout: number
  private owner: string | undefined
  private closing = false
  private ready: (() => void) | undefined
  private incoming: ((account: string, room: string, message: string) => void) | undefined
  private handles = new Set<string>()
  private reset: (() => void) | undefined
  private changed: ((accountId: string, roomId: string) => void) | undefined
  private readonly waiting = new Map<string, (delivery: Delivery) => void>()
  private readonly early = new Map<string, Delivery>()
  private readonly sending = new Map<string, number>()
  private readonly files: TelegramFiles

  constructor(client: Client, timeout = 30000) {
    this.client = client
    this.files = new TelegramFiles(client, bounded)
    this.timeout = timeout
    client.on('update', (event) => this.update(event))
  }

  onReady(listener: () => void) {
    this.ready = listener
    listener()
  }

  onIncoming(listener: (account: string, room: string, message: string) => void) {
    this.incoming = listener
  }

  onActivity(listener: (accountId: string, roomId: string) => void) {
    this.changed = listener
  }
  onReset(listener: () => void) {
    this.reset = listener
  }

  private update(event: Td.Update) {
    if (this.closing) return
    if (
      event._ === 'updateAuthorizationState' &&
      event.authorization_state._ === 'authorizationStateReady'
    ) {
      this.ready?.()
      return
    }
    if (event._ === 'updateFileGenerationStart') {
      void this.files.generate(event)
      return
    }
    if (event._ === 'updateFileGenerationStop') {
      this.files.stop(event.generation_id)
      return
    }
    if (
      event._ === 'updateAuthorizationState' &&
      event.authorization_state._ !== 'authorizationStateReady'
    ) {
      if (this.owner) this.reset?.()
      this.owner = undefined
      this.interrupt()
    } else if (
      this.owner &&
      (event._ === 'updateMessageContent' ||
        event._ === 'updateMessageEdited' ||
        (event._ === 'updateDeleteMessages' && !event.from_cache))
    ) {
      this.changed?.(this.owner, String(event.chat_id))
    } else if (
      event._ === 'updateNewMessage' &&
      this.owner &&
      (event.message.content._ === 'messageText' || Boolean(media(event.message))) &&
      supported(event.message, String(event.message.chat_id))
    ) {
      this.changed?.(this.owner, String(event.message.chat_id))
      if (
        event.message.content._ === 'messageText' &&
        !event.message.edit_date &&
        (!event.message.is_outgoing || String(event.message.chat_id) === this.owner)
      ) {
        this.incoming?.(this.owner, String(event.message.chat_id), String(event.message.id))
      }
    } else if (event._ === 'updateMessageSendSucceeded' || event._ === 'updateMessageSendFailed') {
      const id = String(event.message.chat_id)
      if (this.owner && event._ === 'updateMessageSendSucceeded') this.changed?.(this.owner, id)
      const key = id + ':' + event.old_message_id
      const result: Delivery =
        event._ === 'updateMessageSendFailed'
          ? { status: 'failed' }
          : { status: 'sent', messageId: String(event.message.id) }
      const finish = this.waiting.get(key)
      if (finish) finish(result)
      // TDLib may emit the completion before sendMessage resolves. Hold
      // only the temporary key and outcome for active rooms, never the update.
      else if (this.sending.has(id) && this.early.size < 128) this.early.set(key, result)
    }
  }

  private interrupt() {
    this.files.interrupt()
    for (const finish of this.waiting.values()) finish({ status: 'unknown' })
    this.waiting.clear()
    this.early.clear()
    this.sending.clear()
  }

  async account(): Promise<Account | undefined> {
    const state = await bounded(this.client.invoke({ _: 'getAuthorizationState' }))
    if (state._ !== 'authorizationStateReady') return
    const me = await bounded(this.client.invoke({ _: 'getMe' }))
    if (me.type._ !== 'userTypeRegular')
      throw new ScribeError('Sign in with a personal Telegram account.', 403)
    const id = String(me.id)
    if (this.owner && this.owner !== id) {
      this.interrupt()
      this.reset?.()
    }
    this.owner = id
    this.handles = new Set(me.usernames?.active_usernames.map((name) => '@' + name.toLowerCase()))
    return { id, name: person(me) }
  }

  async rooms(offset: number, limit: number, include?: (id: string) => boolean) {
    const count = offset + limit
    const list = () =>
      bounded(
        this.client.invoke({ _: 'getChats', chat_list: { _: 'chatListMain' }, limit: count + 1 }),
      )
    let chats = await list()
    let ended = false
    // TDLib can return a partial batch before the end. Use the raw chat
    // count for the cursor even when every item in a batch is unsupported.
    for (let attempt = 0; attempt < 5 && chats.chat_ids.length <= count; attempt++) {
      const previous = chats.chat_ids.length
      try {
        await bounded(
          this.client.invoke({
            _: 'loadChats',
            chat_list: { _: 'chatListMain' },
            limit: limit + 1,
          }),
        )
      } catch (error) {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 404))
          throw error
        ended = true
      }
      chats = await list()
      if (ended || chats.chat_ids.length <= previous) break
    }
    const ids = chats.chat_ids.slice(offset, count)
    const entries = await Promise.all(
      ids
        .map(String)
        .filter((id) => !include || include(id))
        .map((id) => this.room(id)),
    )
    const more = ids.length > 0 && (!ended || chats.chat_ids.length > count)
    return {
      rooms: entries.filter((item): item is RoomInfo => Boolean(item)),
      more,
      ...(more ? { nextOffset: offset + ids.length } : {}),
    }
  }

  async room(id: string): Promise<RoomInfo | undefined> {
    const chat = await bounded(this.client.invoke({ _: 'getChat', chat_id: Number(id) }))
    if (
      String(chat.id) !== id ||
      chat.has_protected_content ||
      chat.view_as_topics ||
      chat.is_marked_as_spam ||
      chat.block_list
    )
      return
    if (
      chat.message_sender_id &&
      (chat.message_sender_id._ !== 'messageSenderUser' ||
        String(chat.message_sender_id.user_id) !== this.owner)
    )
      return
    const type = chat.type
    if (type._ === 'chatTypePrivate') {
      if (String(type.user_id) === this.owner) return { id, name: 'Saved Messages', type: 'saved' }
      const user = await bounded(this.client.invoke({ _: 'getUser', user_id: type.user_id }))
      if (user.type._ !== 'userTypeRegular') return
      return { id, name: chat.title, type: 'private' }
    }
    if (type._ === 'chatTypeSupergroup' && !type.is_channel) {
      const group = await bounded(
        this.client.invoke({ _: 'getSupergroup', supergroup_id: type.supergroup_id }),
      )
      if (
        !group.is_channel &&
        !group.is_forum &&
        !group.is_broadcast_group &&
        !group.is_direct_messages_group &&
        member(group.status)
      )
        return { id, name: chat.title, type: 'group' }
    }
    if (type._ === 'chatTypeBasicGroup') {
      const group = await bounded(
        this.client.invoke({ _: 'getBasicGroup', basic_group_id: type.basic_group_id }),
      )
      if (group.is_active && member(group.status)) return { id, name: chat.title, type: 'group' }
    }
    return
  }

  private async text(
    m: Td.message,
    roomId: string,
    users = new Map<number, Promise<Td.user>>(),
  ): Promise<Message | undefined> {
    if (!this.owner || !supported(m, roomId)) return
    const file = media(m)
    const text = m.content._ === 'messageText' ? m.content.text.text : file?.caption
    if (text === undefined) return
    let sender = 'Group'
    let regular = false
    if (m.sender_id._ === 'messageSenderUser') {
      if (String(m.sender_id.user_id) === this.owner) {
        sender = 'You'
        regular = true
      } else {
        const id = m.sender_id.user_id
        const lookup = users.get(id) ?? bounded(this.client.invoke({ _: 'getUser', user_id: id }))
        users.set(id, lookup)
        const user = await lookup
        sender = person(user)
        regular = user.type._ === 'userTypeRegular'
      }
    }
    const eligible =
      regular &&
      m.can_be_saved &&
      m.content._ === 'messageText' &&
      !m.forward_info &&
      !m.import_info &&
      !m.via_bot_user_id
    const mentioned =
      m.content._ === 'messageText' &&
      m.content.text.entities.some(
        (entity) =>
          (entity.type._ === 'textEntityTypeMentionName' &&
            String(entity.type.user_id) === this.owner) ||
          (entity.type._ === 'textEntityTypeMention' &&
            this.handles.has(
              text.slice(entity.offset, entity.offset + entity.length).toLowerCase(),
            )),
      )
    const reply =
      m.reply_to?._ === 'messageReplyToMessage' &&
      String(m.reply_to.chat_id) === roomId &&
      m.reply_to.message_id > 0
        ? String(m.reply_to.message_id)
        : undefined
    return {
      id: String(m.id),
      text,
      ...(eligible && !m.reply_to && { contextEligible: true as const }),
      ...(eligible &&
        (!m.is_outgoing || roomId === this.owner) &&
        (m.is_outgoing ||
          (m.sender_id._ === 'messageSenderUser' &&
            String(m.sender_id.user_id) !== this.owner)) && {
          incoming: { mentioned, ...(reply && { replyTo: reply }) },
        }),
      ...(file ? { attachment: file.metadata } : {}),
      sender,
      outgoing: m.is_outgoing,
      createdAt: m.date * 1000,
      editedAt: m.edit_date * 1000,
    }
  }

  async history(roomId: string, before?: string, limit = 40) {
    const read = () =>
      bounded(
        this.client.invoke({
          _: 'getChatHistory',
          chat_id: Number(roomId),
          from_message_id: Number(before ?? 0),
          offset: 0,
          limit,
          only_local: false,
        }),
      )
    let batch = await read()
    // A short local page may contain just the inclusive anchor while
    // TDLib is fetching the older page. Never return the same cursor.
    if (before && batch.messages.length === 1 && String(batch.messages[0]?.id) === before)
      batch = await read()
    const rows = batch.messages.filter((m): m is Td.message =>
      Boolean(m && String(m.id) !== before),
    )
    // Resolve a sender once per history page, including in the combined feed.
    const users = new Map<number, Promise<Td.user>>()
    const messages = await Promise.all(rows.reverse().map((m) => this.text(m, roomId, users)))
    const oldest = rows[0]
    return {
      messages: messages.filter((m): m is Message => Boolean(m)),
      ...(oldest ? { next: String(oldest.id) } : {}),
    }
  }

  async message(roomId: string, id: string) {
    const m = await bounded(
      this.client.invoke({ _: 'getMessage', chat_id: Number(roomId), message_id: Number(id) }),
    )
    return this.text(m, roomId)
  }

  async download(roomId: string, id: string) {
    const owner = this.owner
    const message = await bounded(
      this.client.invoke({ _: 'getMessage', chat_id: Number(roomId), message_id: Number(id) }),
    )
    if (
      !owner ||
      this.closing ||
      this.owner !== owner ||
      String(message.id) !== id ||
      !supported(message, roomId)
    )
      throw new ScribeError('This attachment is unavailable.', 403)
    return this.files.download(message)
  }

  async view(roomId: string, ids: string[]) {
    await bounded(
      this.client.invoke({
        _: 'viewMessages',
        chat_id: Number(roomId),
        message_ids: ids.map(Number),
        source: { _: 'messageSourceChatHistory' },
        force_read: true,
      }),
    )
  }

  async send(
    roomId: string,
    text: string,
    replyTo?: string,
    file?: TelegramFile,
  ): Promise<Delivery> {
    const owner = this.owner
    if (!owner || this.closing) return { status: 'failed' }
    this.sending.set(roomId, (this.sending.get(roomId) ?? 0) + 1)
    const upload = file ? this.files.prepare(file) : undefined
    let key = ''
    try {
      const result = await bounded(
        this.client.invoke({
          _: 'sendMessage',
          chat_id: Number(roomId),
          ...(replyTo
            ? {
                reply_to: { _: 'inputMessageReplyToMessage' as const, message_id: Number(replyTo) },
              }
            : {}),
          input_message_content: upload
            ? {
                _: 'inputMessageDocument',
                document: upload.document,
                caption: { _: 'formattedText', text, entities: [] },
              }
            : {
                _: 'inputMessageText',
                text: { _: 'formattedText', text, entities: [] },
                link_preview_options: { _: 'linkPreviewOptions', is_disabled: true },
                clear_draft: false,
              },
        }),
        this.timeout,
      )
      if (this.owner !== owner || this.closing || String(result.chat_id) !== roomId)
        return { status: 'unknown' }
      if (!result.sending_state) return { status: 'sent', messageId: String(result.id) }
      if (result.sending_state._ === 'messageSendingStateFailed') return { status: 'failed' }
      key = roomId + ':' + result.id
      const done = this.early.get(key)
      if (done) return done
      return await bounded(
        new Promise<Delivery>((resolve) => this.waiting.set(key, resolve)),
        this.timeout,
      )
    } catch (error) {
      // A transport failure cannot prove non-delivery. Do not retry.
      return {
        status:
          error && typeof error === 'object' && '_' in error && error._ === 'error'
            ? 'failed'
            : 'unknown',
      }
    } finally {
      upload?.clear()
      this.waiting.delete(key)
      this.early.delete(key)
      const left = (this.sending.get(roomId) ?? 1) - 1
      if (left) this.sending.set(roomId, left)
      else {
        this.sending.delete(roomId)
        for (const early of this.early.keys())
          if (early.startsWith(roomId + ':')) this.early.delete(early)
      }
    }
  }

  async close() {
    this.closing = true
    this.interrupt()
    await bounded(this.client.close(), 5000)
  }
}
