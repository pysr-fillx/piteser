import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { rules, matchRule, type RecordWork } from './rules.ts'
import { Ledger, type ScribeNotice } from './ledger.ts'
import { validateAttachment } from './file-check.ts'
import {
  ScribeError,
  type Account,
  type Delivery,
  type DisplayMessage,
  type InboxEntry,
  type Message,
  type PersonalAgent,
  type Room,
  type RoomInfo,
  type TelegramClient,
  type TelegramFile,
} from './types.ts'

const numeric = z
  .string()
  .regex(/^[1-9]\d{0,15}$/)
  .refine((n) => Number.isSafeInteger(Number(n)))
const roomRef = z.object({
  accountId: numeric,
  roomId: z
    .string()
    .regex(/^-?[1-9]\d{0,15}$/)
    .refine((n) => Number.isSafeInteger(Number(n))),
})
const selection = z
  .array(numeric)
  .min(1)
  .max(50)
  .refine((ids) => new Set(ids).size === ids.length)
const draftText = z
  .string()
  .max(4096)
  .refine((s) => Boolean(s.trim()) && s.isWellFormed() && !s.includes('\0') && !s.includes('\r'))
const version = z.string().regex(/^[a-f0-9]{64}$/)
const command = z.discriminatedUnion('op', [
  roomRef.extend({ op: z.literal('access'), approve: z.boolean() }).strict(),
  roomRef
    .extend({
      op: z.literal('messages'),
      before: numeric.optional(),
      accessVersion: version.optional(),
    })
    .strict(),
  roomRef.extend({ op: z.literal('rules'), accessVersion: version, rules }).strict(),
  roomRef.extend({ op: z.literal('work'), accessVersion: version, messageId: numeric }).strict(),
  roomRef.extend({ op: z.literal('file'), messageId: numeric }).strict(),
  roomRef
    .extend({
      op: z.literal('file-draft'),
      text: z
        .string()
        .max(1024)
        .refine((s) => s.isWellFormed() && !s.includes('\0') && !s.includes('\r')),
      replyTo: numeric.optional(),
      file: z.strictObject({ name: z.string(), type: z.string(), bytes: z.instanceof(Uint8Array) }),
    })
    .strict(),
  roomRef.extend({ op: z.literal('view'), messageIds: selection }).strict(),
  roomRef
    .extend({
      op: z.literal('draft'),
      text: draftText,
      replyTo: numeric.optional(),
    })
    .strict(),
  roomRef
    .extend({
      op: z.literal('agent'),
      accessVersion: version,
      task: z.enum(['ask', 'draft']),
      provider: z.enum(['cod', 'claudeo']),
      prompt: z.string().trim().min(1).max(2000),
      messages: z
        .array(z.strictObject({ id: numeric, contextVersion: version }))
        .max(10)
        .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length),
      consent: z.boolean(),
    })
    .strict(),
  roomRef.extend({ op: z.literal('decide'), revision: z.uuid(), approve: z.boolean() }).strict(),
])
const page = z
  .object({
    approved: z.literal('1').optional(),
    offset: z.coerce.number().int().min(0).max(1000000).default(0),
    limit: z.coerce.number().int().min(1).max(100).default(100),
  })
  .strict()

export type Draft = {
  account: Account
  room: Extract<Room, { approved: true }>
  revision: string
  expiresAt: number
  text: string
  replyTo?: Message
  file?: NonNullable<Message['attachment']> & { sha256: string }
}
type Discovered = {
  info: RoomInfo
  shown: Map<string, string>
  before: Set<string>
  intent: number
  key?: string
  preview?: Draft
  file?: TelegramFile
  agent?: AbortController
}
type Device = Map<string, Discovered>
type Authorization = {
  session: string
  active: () => boolean
  agent?: PersonalAgent
  signal?: AbortSignal
}
type Job = {
  verify: () => Promise<void>
  send: () => Promise<Delivery>
  resolve: (result: Delivery) => void
  reject: (error: unknown) => void
}

export class Scribe {
  private readonly client: TelegramClient
  private readonly ledger: Ledger
  private readonly devices = new Map<string, Device>()
  private readonly permissions = new Map<string, number>()
  private readonly calls = new Set<Promise<unknown>>()
  private readonly pending = new Map<string, Job>()
  private accountId: string | undefined
  private epoch = 0
  private change = randomUUID()
  private lastActivity = randomUUID()

  get activity() {
    return this.lastActivity
  }

  get revision() {
    return this.change
  }
  private closing = false
  private readonly timer: NodeJS.Timeout
  private readonly now: () => number

  constructor(
    client: TelegramClient,
    options: { directory: string; key: string; now?: () => number },
  ) {
    this.client = client
    this.ledger = new Ledger(options.directory, options.key)
    this.now = options.now ?? Date.now
    this.ledger.subscribe(({ type, key }) => {
      if (type.startsWith('room.') || type === 'account.reset') this.change = randomUUID()
      if (type === 'inbox.changed') this.lastActivity = randomUUID()
      if (type !== 'send.approved') return
      // The only sender runs after every subscriber sees the committed decision.
      const job = this.pending.get(key)
      if (!job) return
      this.pending.delete(key)
      void Promise.resolve()
        .then(() => this.deliver(key, job))
        .then(job.resolve, job.reject)
    })
    client.onActivity?.((accountId, id) => {
      if (!this.closing && this.accountId === accountId) this.ledger.activity(id)
    })
    client.onReset?.(() => {
      if (!this.closing) this.reset()
    })
    this.timer = setInterval(() => {
      for (const device of this.devices.values())
        for (const room of device.values())
          if (room.preview && room.preview.expiresAt <= this.now()) this.invalidate(room)
    }, 30000).unref()
  }

  private recordWork: RecordWork | undefined
  private readonly queues = new Map<string, Promise<void>>()

  attachWork(record: RecordWork) {
    this.recordWork = record
    // Bind the ledger after a service restart even with no browser open.
    this.client.onReady?.(() => {
      if (this.closing) return
      const call = this.identity({ session: '', active: () => true }).catch(() => undefined)
      this.calls.add(call)
      void call.finally(() => this.calls.delete(call))
    })
    this.client.onIncoming?.((account, room, message) => {
      void this.receive(account, room, message).catch(() => {
        console.warn('Could not process a Telegram Personal work trigger.')
      })
    })
  }

  // Serialize per chat so an immediate reply cannot overtake its parent.
  // Authorization is pinned when the update arrives, before waiting.
  async receive(accountId: string, roomId: string, messageId: string) {
    if (this.closing || !this.recordWork || this.accountId !== accountId) return
    const generation = this.ledger.grant(roomId)
    if (!generation) return
    const { rules: policy, revision, since } = this.ledger.policy(generation)
    if (policy.mode === 'off') return
    const epoch = this.epoch
    const valid = () =>
      !this.closing &&
      this.accountId === accountId &&
      this.epoch === epoch &&
      this.ledger.grant(roomId) === generation &&
      this.ledger.policy(generation).revision === revision
    const key = this.ledger.digest('work', generation, messageId)
    const run = async () => {
      if (!valid() || this.ledger.root(key)) return
      const room = await this.client.room(roomId)
      if (!valid() || !room || room.id !== roomId) return
      const message = await this.client.message(roomId, messageId)
      if (!valid() || !message || message.id !== messageId || message.createdAt < since) return
      const reply = message.incoming?.replyTo
      const parent = reply && this.ledger.root(this.ledger.digest('work', generation, reply))
      const reason = matchRule(room, message, policy, parent)
      if (!reason) return
      const account = await this.client.account()
      if (!valid() || account?.id !== accountId) return
      const root = reason === 'reply' && parent ? parent : key
      const assigned = policy.mode === 'assign'
      const result = this.recordWork?.({
        key,
        reason,
        create: assigned || (room.type === 'saved' && reason === 'command'),
        ...(root !== key && { parent: root }),
        ...(assigned && { owner: policy.owner }),
      })
      if (result) this.ledger.remember(generation, key, root, roomId, messageId)
    }
    const task = (this.queues.get(roomId) ?? Promise.resolve()).then(run, run)
    this.queues.set(roomId, task)
    this.calls.add(task)
    try {
      await task
    } finally {
      this.calls.delete(task)
      if (this.queues.get(roomId) === task) this.queues.delete(roomId)
    }
  }

  private async source(auth: Authorization, data: unknown) {
    const { key } = z.strictObject({ key: version }).parse(data)
    const account = await this.identity(auth)
    const pointers = this.ledger.pointers(key)
    const pointer = pointers[0]
    if (!account || !pointer) throw new ScribeError('This private source is unavailable.', 403)
    const { roomId, generation } = pointer
    const revision = this.change
    const check = () => {
      this.ensure(auth)
      auth.signal?.throwIfAborted()
      if (
        account.id !== this.accountId ||
        this.change !== revision ||
        this.ledger.grant(roomId) !== generation
      )
        throw new ScribeError('Access to this private source changed.', 403)
    }
    check()
    const room = await this.client.room(roomId)
    check()
    if (room?.id !== roomId) throw new ScribeError('This private source is unavailable.', 403)
    const messages: Message[] = []
    for (const link of pointers) {
      if (link.roomId !== roomId || link.generation !== generation) continue
      const message = await this.client.message(roomId, link.messageId)
      check()
      if (message?.id === link.messageId) messages.push(message)
    }
    await this.identity(auth)
    check()
    if (!messages.length) throw new ScribeError('Message no longer available.', 404)
    return { room: this.approved(room), thread: messages.sort((a, b) => a.createdAt - b.createdAt) }
  }

  subscribe(listener: (notice: ScribeNotice) => void) {
    return this.ledger.subscribe(listener)
  }

  private async deliver(key: string, job: Job) {
    try {
      await job.verify()
    } catch (error) {
      this.ledger.settle(key, 'failed')
      throw error
    }
    if (!this.ledger.claim(key)) throw new ScribeError('This draft was already submitted.')
    let delivery: Delivery
    try {
      delivery = await job.send()
    } catch (error) {
      if (error instanceof ScribeError) {
        this.ledger.settle(key, 'failed')
        throw error
      }
      delivery = { status: 'unknown' }
    }
    this.ledger.settle(key, delivery.status)
    return delivery
  }

  private invalidate(state: Discovered) {
    state.intent++
    state.agent?.abort()
    delete state.agent
    const key = state.key
    delete state.key
    delete state.preview
    delete state.file
    if (key) this.ledger.decide(key, false)
  }

  private reset() {
    this.epoch++
    this.permissions.clear()
    for (const session of this.devices.keys()) this.forget(session)
    this.accountId = undefined
    this.ledger.clear()
  }

  forget(session: string) {
    const device = this.devices.get(session)
    if (device) for (const state of device.values()) this.invalidate(state)
    this.devices.delete(session)
  }

  expire(active: (session: string) => boolean) {
    for (const session of this.devices.keys()) if (!active(session)) this.forget(session)
  }

  private ensure(auth: Authorization) {
    if (this.closing || !auth.active()) throw new ScribeError('Pair this device again.', 401)
  }

  private async identity(auth: Authorization) {
    const epoch = this.epoch
    const account = await this.client.account()
    this.ensure(auth)
    if (epoch !== this.epoch) throw new ScribeError('Account changed. Refresh the chat list.')
    if (this.accountId && this.accountId !== account?.id) this.reset()
    if (account && !this.accountId) {
      this.ledger.bind(account.id)
      this.accountId = account.id
    }
    return account
  }

  // This is a display invalidation hint only. Authorize against the ledger on
  // every request, even when the browser missed a revoke and a later re-grant.
  private approved(info: RoomInfo, generation = this.ledger.grant(info.id)): Draft['room'] {
    if (!generation)
      throw new ScribeError('Room permissions changed. Reopen Telegram Personal.', 403)
    const { rules, revision } = this.ledger.policy(generation)
    return {
      ...info,
      approved: true,
      rules,
      accessVersion: this.ledger.digest('access', generation, revision),
    }
  }

  async connected(auth: Authorization) {
    this.ensure(auth)
    return !!(await this.identity(auth))
  }

  // A bounded, on-demand view of the most recent approved conversations.
  // Never register these rows as opened, mark them read or persist their text.
  private async inbox(auth: Authorization) {
    const account = await this.identity(auth)
    const revision = this.change
    const check = () => {
      this.ensure(auth)
      auth.signal?.throwIfAborted()
      if (!account || account.id !== this.accountId || this.change !== revision)
        throw new ScribeError('Chat access changed. Refresh the inbox.')
    }
    check()
    const count = this.ledger.grantCount()
    const rooms = new Map<string, Draft['room']>()
    let offset = 0
    while (rooms.size < Math.min(20, count) && offset < 500) {
      const result = await this.client.rooms(offset, 100, (id) => Boolean(this.ledger.grant(id)))
      check()
      for (const info of result.rooms) {
        if (this.ledger.grant(info.id)) rooms.set(info.id, this.approved(info))
        if (rooms.size >= 20) break
      }
      if (!result.more) break
      const next = result.nextOffset ?? offset + 100
      if (next <= offset) break
      offset = next
    }
    const entries: InboxEntry[] = []
    for (const room of rooms.values()) {
      check()
      const history = await this.client.history(room.id, undefined, 10)
      check()
      for (const message of history.messages.slice(-10)) {
        if (!message.text.trim()) continue
        entries.push({
          key: this.ledger.digest('inbox', room.accessVersion, message.id),
          accessVersion: room.accessVersion,
          chat: room.name,
          type: room.type,
          sender: message.sender,
          text: Array.from(message.text).slice(0, 240).join(''),
          createdAt: message.createdAt,
        })
      }
    }
    await this.identity(auth)
    check()
    return { entries, partial: rooms.size < count }
  }

  private async discover(auth: Authorization, query: string) {
    const { offset, limit, approved } = page.parse(Object.fromEntries(new URLSearchParams(query)))
    const account = await this.identity(auth)
    if (!account) return { status: 'login', rooms: [], more: false }
    const epoch = this.epoch
    const result = await this.client.rooms(
      offset,
      limit,
      approved ? (id) => !!this.ledger.grant(id) : undefined,
    )
    if ((await this.identity(auth))?.id !== account.id || epoch !== this.epoch)
      throw new ScribeError('Account changed. Refresh the chat list.')
    let device = this.devices.get(auth.session)
    if (!device) {
      device = new Map()
      this.devices.set(auth.session, device)
    }
    const rooms = result.rooms
      .filter((info) => !approved || this.ledger.grant(info.id))
      .map((info) => {
        const old = device.get(info.id)
        if (!old || old.info.name !== info.name || old.info.type !== info.type) {
          if (old) this.invalidate(old)
          device.set(info.id, { info: { ...info }, shown: new Map(), before: new Set(), intent: 0 })
        }
        const generation = this.ledger.grant(info.id)
        return generation ? this.approved(info, generation) : { ...info, approved: false as const }
      })
    return {
      status: 'ready',
      account,
      rooms,
      approvedCount: this.ledger.grantCount(),
      more: result.more,
      ...(result.more ? { nextOffset: result.nextOffset ?? offset + limit } : {}),
    }
  }

  request(route: string, data: unknown, auth: Authorization) {
    const call = this.handle(route, data, auth)
    this.calls.add(call)
    return call.finally(() => this.calls.delete(call))
  }

  private async handle(route: string, data: unknown, auth: Authorization) {
    this.ensure(auth)
    if (route === 'POST /api/telegram-personal/source') return this.source(auth, data)
    if (route === 'GET /api/telegram-personal/inbox') return this.inbox(auth)
    if (/^GET \/api\/telegram-personal(?:\?|$)/.test(route))
      return this.discover(auth, route.split('?')[1] ?? '')
    if (route === 'POST /api/telegram-personal/revoke-all') {
      const { accountId } = z
        .object({ accountId: numeric, confirm: z.literal(true) })
        .strict()
        .parse(data)
      if ((await this.identity(auth))?.id !== accountId)
        throw new ScribeError('Account changed. Refresh the chat list.')
      this.epoch++
      this.change = randomUUID()
      for (const session of this.devices.keys()) this.forget(session)
      this.ledger.revokeAll()
      return { ok: true }
    }
    const path =
      /^POST \/api\/telegram-personal\/(access|messages|view|draft|decide|file|file-draft|agent|rules|work)$/.exec(
        route,
      )
    if (!path) throw new ScribeError('Not found.', 404)
    const input = command.parse({ ...z.record(z.string(), z.unknown()).parse(data), op: path[1] })
    const { roomId, accountId } = input
    const device = this.devices.get(auth.session)
    const state = device?.get(roomId)
    if (!device || !state) throw new ScribeError('Open this room in Telegram Personal first.', 403)
    const generation = this.ledger.grant(roomId)
    const policy = generation ? this.ledger.policy(generation) : undefined
    const epoch = this.epoch
    const permission = (this.permissions.get(roomId) ?? 0) + 1
    const check = () => {
      this.ensure(auth)
      if (
        this.accountId !== accountId ||
        epoch !== this.epoch ||
        this.devices.get(auth.session) !== device ||
        device.get(roomId) !== state
      )
        throw new ScribeError('The room or account changed. Refresh the chat list.')
      if (
        generation !== this.ledger.grant(roomId) ||
        (generation && this.ledger.policy(generation).revision !== policy?.revision)
      )
        throw new ScribeError('Room permissions changed. Reopen Telegram Personal.', 403)
    }
    const current = async () => {
      const account = await this.identity(auth)
      check()
      if (!account) throw new ScribeError('Sign in locally before opening Telegram Personal.', 403)
      return account
    }
    check()
    if (input.op === 'access') this.permissions.set(roomId, permission)
    if (input.op !== 'access' && !generation)
      throw new ScribeError('Approve this room before reading or sending.', 403)
    if (input.op === 'draft' || input.op === 'file-draft') this.invalidate(state)
    const intent = state.intent
    const account = await current()
    if (input.op === 'access' && this.permissions.get(roomId) !== permission)
      throw new ScribeError('A newer room decision replaced this request.')
    if (input.op === 'access' && !input.approve) {
      this.ledger.access(roomId, false)
      for (const entries of this.devices.values()) {
        const room = entries.get(roomId)
        if (room) {
          room.before.clear()
          room.shown.clear()
          this.invalidate(room)
        }
      }
      return { room: { ...state.info, approved: false as const } }
    }
    const room = await this.client.room(roomId)
    check()
    if (
      !room ||
      room.id !== roomId ||
      room.type !== state.info.type ||
      room.name !== state.info.name
    ) {
      this.invalidate(state)
      device.delete(roomId)
      throw new ScribeError('Room changed. Refresh the room list.')
    }
    if (input.op === 'access') {
      if (this.permissions.get(roomId) !== permission)
        throw new ScribeError('A newer room decision replaced this request.')
      this.ledger.access(roomId, true)
      return { room: this.approved(room) }
    }
    const authorized = this.approved(room, generation)
    if (
      'accessVersion' in input &&
      input.accessVersion &&
      input.accessVersion !== authorized.accessVersion
    )
      throw new ScribeError('Chat access changed. Reopen the conversation.', 403)
    if (input.op === 'rules') {
      if (!generation) throw new ScribeError('Approve this chat first.', 403)
      this.ledger.configure(roomId, generation, input.rules, this.now())
      for (const entries of this.devices.values()) {
        const entry = entries.get(roomId)
        if (entry) this.invalidate(entry)
      }
      return { room: this.approved(room) }
    }
    if (
      !authorized.rules.write &&
      (input.op === 'draft' ||
        input.op === 'file-draft' ||
        (input.op === 'agent' && input.task === 'draft') ||
        (input.op === 'decide' && input.approve))
    )
      throw new ScribeError('Sending is disabled for this chat.', 403)
    const shown = (id: string) => {
      const stamp = state.shown.get(id)
      if (!stamp) throw new ScribeError('Open the message first.', 403)
      return stamp
    }
    const fresh = async (id: string) => {
      const stamp = shown(id)
      const message = await this.client.message(roomId, id)
      check()
      if (!message || message.id !== id || stamp !== this.ledger.digest(message))
        throw new ScribeError('The selected message changed. Refresh this room.')
      return message
    }
    const contextVersion = (message: Message) =>
      authorized.rules.context &&
      message.contextEligible &&
      !message.attachment &&
      message.text.trim()
        ? this.ledger.digest('context', auth.session, generation, message)
        : undefined
    switch (input.op) {
      case 'work': {
        if (!this.recordWork || !generation) throw new ScribeError('Work is unavailable.', 503)
        const message = await fresh(input.messageId)
        await current()
        const key = this.ledger.digest('work', generation, message.id)
        const root = this.ledger.root(key) ?? key
        const result = this.recordWork({ key: root, reason: 'manual', create: true })
        if (!result) throw new ScribeError('This request is no longer active.')
        this.ledger.remember(generation, key, root, roomId, message.id)
        return result
      }
      case 'file': {
        if (!this.client.download) throw new ScribeError('File downloads are unavailable.', 503)
        const { attachment } = await fresh(input.messageId)
        if (!attachment) throw new ScribeError('This message has no downloadable attachment.', 404)
        const bytes = await this.client.download(roomId, input.messageId)
        check()
        await fresh(input.messageId)
        await current()
        if (bytes.byteLength !== attachment.size)
          throw new ScribeError('This attachment changed. Refresh the room.')
        validateAttachment({ ...attachment, bytes })
        return { attachment, bytes }
      }
      case 'messages': {
        if (input.before && !state.before.has(input.before))
          throw new ScribeError('Load the previous page first.', 400)
        const history = await this.client.history(roomId, input.before)
        await current()
        const messages: DisplayMessage[] = history.messages.map((message) => {
          state.shown.set(message.id, this.ledger.digest(message))
          const token = contextVersion(message)
          return token ? { ...message, contextVersion: token } : message
        })
        if (history.next) state.before.add(history.next)
        return { ...history, messages }
      }
      case 'view': {
        for (const id of input.messageIds) shown(id)
        await this.client.view(roomId, input.messageIds)
        check()
        return { ok: true }
      }
      case 'agent':
      case 'file-draft':
      case 'draft': {
        let text: string
        if (input.op === 'agent') {
          if (!auth.agent || !authorized.rules.context)
            throw new ScribeError('Agent access is unavailable for this chat.', 403)
          if (input.messages.length && !input.consent)
            throw new ScribeError('Permission for this selection is required.', 403)
          if (state.agent || (input.task === 'draft' && state.preview))
            throw new ScribeError('Finish the current request or review first.')
          const controller = new AbortController()
          state.agent = controller
          const signal = auth.signal
            ? AbortSignal.any([controller.signal, auth.signal])
            : controller.signal
          try {
            const selected = []
            for (const item of input.messages) {
              const message = await fresh(item.id)
              if (contextVersion(message) !== item.contextVersion)
                throw new ScribeError('The context changed. Select messages again.', 403)
              selected.push({ text: message.text, outgoing: message.outgoing })
            }
            await current()
            signal.throwIfAborted()
            const answer = await auth.agent({
              provider: input.provider,
              task: input.task,
              prompt: input.prompt,
              messages: selected,
              signal,
            })
            await current()
            signal.throwIfAborted()
            if (input.task === 'ask') return { answer }
            text = draftText.parse(answer)
          } finally {
            if (state.agent === controller) delete state.agent
          }
        } else text = input.text
        const replyTo =
          input.op !== 'agent' && input.replyTo ? await fresh(input.replyTo) : undefined
        await current()
        if (intent !== state.intent) throw new ScribeError('The draft changed. Review it again.')
        let file: Draft['file']
        if (input.op === 'file-draft') {
          const metadata = validateAttachment(input.file)
          // Keep at most one staged file per paired session, across rooms.
          for (const entry of device.values()) if (entry.file) this.invalidate(entry)
          const bytes = Uint8Array.from(input.file.bytes)
          state.file = { name: metadata.name, type: metadata.type, bytes }
          file = { ...metadata, sha256: createHash('sha256').update(bytes).digest('hex') }
        }
        const preview: Draft = {
          account,
          room: this.approved(room, generation),
          text,
          ...(replyTo ? { replyTo } : {}),
          ...(file ? { file } : {}),
          expiresAt: this.now() + 300000,
          revision: randomUUID(),
        }
        state.key = this.ledger.digest('send', auth.session, accountId, roomId, preview.revision)
        this.ledger.request(state.key)
        state.preview = structuredClone(preview)
        return preview
      }
      case 'decide': {
        const preview = state.preview
        const token = this.ledger.digest('send', auth.session, accountId, roomId, input.revision)
        if (!preview || preview.revision !== input.revision) {
          if (this.ledger.uncertain(token)) return { status: 'unknown' }
          throw new ScribeError('This review is no longer valid. Review a new draft.')
        }
        if (!input.approve) {
          this.invalidate(state)
          return { status: 'denied' }
        }
        const valid = () => {
          check()
          if (state.preview !== preview || state.key !== token || preview.expiresAt <= this.now())
            throw new ScribeError('This review expired or changed. Review a new draft.')
          if (Boolean(preview.file) !== Boolean(state.file))
            throw new ScribeError('Review this file again.')
        }
        valid()
        const completion = Promise.withResolvers<Delivery>()
        const job: Job = {
          ...completion,
          verify: async () => {
            if (preview.replyTo) {
              const target = await fresh(preview.replyTo.id)
              if (this.ledger.digest(target) !== this.ledger.digest(preview.replyTo))
                throw new ScribeError('The reply target changed. Review a new draft.')
            }
            const destination = await this.client.room(roomId)
            if (
              !destination ||
              destination.id !== roomId ||
              destination.type !== preview.room.type ||
              destination.name !== preview.room.name
            )
              throw new ScribeError('Room changed. Review a new draft.')
            const verified = await current()
            if (verified.name !== preview.account.name)
              throw new ScribeError('Account changed. Review a new draft.')
            valid()
          },
          send: () => {
            // Recheck synchronously after the durable claim and immediately
            // before I/O, even if another subscriber invalidated the preview.
            valid()
            const file = state.file
            delete state.file
            delete state.preview
            delete state.key
            if (file) return this.client.send(roomId, preview.text, preview.replyTo?.id, file)
            return this.client.send(roomId, preview.text, preview.replyTo?.id)
          },
        }
        this.pending.set(token, job)
        try {
          if (!this.ledger.decide(token, true))
            throw new ScribeError('This draft was already submitted.')
          return await completion.promise
        } finally {
          this.pending.delete(token)
          if (state.preview === preview && state.key === token && preview.expiresAt <= this.now())
            this.invalidate(state)
        }
      }
    }
  }

  async close() {
    if (this.closing) return
    this.closing = true
    clearInterval(this.timer)
    for (const session of this.devices.keys()) this.forget(session)
    try {
      await this.client.close()
    } finally {
      await Promise.allSettled(this.calls)
      this.ledger.close()
    }
  }
}
