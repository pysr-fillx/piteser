import { ECDH } from 'node:crypto'
import { AgentError, type Notice, type Store } from '@piteser/agent'
import {
  generateVAPIDKeys,
  sendNotification,
  WebPushError,
  type PushSubscription,
  type RequestOptions,
} from 'web-push'
import { z } from 'zod'
import { DeviceNotifications, isQuiet } from './notification-preferences.ts'

// The browser supplies this URL. Accept only canonical push service destinations.
function pushEndpoint(value: string) {
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.port || value !== url.origin + url.pathname)
    return false
  if (/^([a-z0-9-]+\.)+push\.apple\.com$/.test(url.hostname)) return /^\/[\w-]+$/.test(url.pathname)
  if (url.hostname === 'fcm.googleapis.com') return /^\/(fcm\/send|wp)\/[\w:-]+$/.test(url.pathname)
  return (
    url.hostname === 'updates.push.services.mozilla.com' &&
    /^\/wpush\/v[12]\/[\w-]+={0,2}$/.test(url.pathname)
  )
}

const subscription = z.strictObject({
  endpoint: z.string().max(2048).refine(pushEndpoint),
  expirationTime: z
    .int()
    .refine((time) => time > Date.now())
    .nullish(),
  keys: z.strictObject({
    auth: z
      .string()
      .length(22)
      .refine((key) => Buffer.from(key, 'base64url').toString('base64url') === key),
    p256dh: z
      .string()
      .length(87)
      .refine((key) => {
        try {
          const bytes = Buffer.from(key, 'base64url')
          return ECDH.convertKey(bytes, 'prime256v1').toString('base64url') === key
        } catch {
          return false
        }
      }),
  }),
})

const messages = {
  test: 'Notifications are on.',
  approval: 'A request needs your approval.',
  reply: 'A reply is ready.',
  board: 'A discussion is complete.',
  mention: 'A Slack request needs review.',
  digest: 'Your morning digest is ready.',
}
type Alert = Exclude<keyof typeof messages, 'test'>
const alerts = new Map<Notice['type'], Alert>([
  ['run.completed', 'reply'],
  ['approval.requested', 'approval'],
  ['discussion.completed', 'board'],
  ['slack.review_requested', 'mention'],
  ['slack.reply_failed', 'mention'],
  ['slack.delivery_unknown', 'mention'],
])
type Sender = (
  subscription: PushSubscription,
  payload: string,
  options: RequestOptions,
) => Promise<unknown>
type Target = { id: number; session: string; endpoint: string; auth: string; p256dh: string }

export class Notifications {
  readonly publicKey: string
  readonly preferences: DeviceNotifications
  readonly #timer: NodeJS.Timeout
  readonly #store: Store
  readonly #send: Sender
  readonly #options: RequestOptions
  readonly #detach: () => void
  readonly #pending = new Set<Promise<unknown>>()

  constructor(
    store: Store,
    subject = 'https://github.com/pysr-fillx/piteser',
    sender: Sender = sendNotification,
  ) {
    this.#store = store
    this.#send = sender
    const { db } = store
    db.exec(`
      CREATE TABLE IF NOT EXISTS push_vapid (
        id INTEGER PRIMARY KEY CHECK (id = 1), publicKey TEXT NOT NULL, privateKey TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session TEXT UNIQUE NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, endpoint TEXT UNIQUE NOT NULL,
        auth TEXT NOT NULL, p256dh TEXT NOT NULL, expires INTEGER
      ) STRICT;
    `)
    const read = db.prepare('SELECT publicKey, privateKey FROM push_vapid WHERE id = 1')
    let keys = read.get()
    if (!keys) {
      const pair = generateVAPIDKeys()
      db.prepare('INSERT OR IGNORE INTO push_vapid VALUES (1, ?, ?)').run(
        pair.publicKey,
        pair.privateKey,
      )
      keys = read.get()!
    }
    this.publicKey = String(keys.publicKey)
    this.#options = {
      vapidDetails: { subject, publicKey: this.publicKey, privateKey: String(keys.privateKey) },
      timeout: 5000,
      TTL: 300,
    }
    this.preferences = new DeviceNotifications(store)
    const check = () => void this.checkDigests().catch(() => {})
    this.#timer = setInterval(check, 30_000).unref()
    check()
    this.#detach = store.subscribe((notice) => {
      const kind = alerts.get(notice.type)
      if (!kind) return
      // Notifications are best effort. An unavailable push service must never fail a command.
      void this.#track(this.#broadcast(notice, kind)).catch(() => {})
    })
  }

  subscribe(sessionId: string, input: unknown) {
    const parsed = subscription.safeParse(input)
    if (!parsed.success) throw new AgentError('Invalid or expired push subscription.')
    const { endpoint, keys, expirationTime } = parsed.data
    const result = this.#store.db
      .prepare(`
      INSERT OR REPLACE INTO push_subscriptions (session, endpoint, auth, p256dh, expires)
      SELECT id, ?, ?, ?, ? FROM sessions WHERE id = ? AND expires > ?
    `)
      .run(endpoint, keys.auth, keys.p256dh, expirationTime ?? null, sessionId, Date.now())
    if (!result.changes) throw new AgentError('Session expired.', 401)
  }

  unsubscribe(sessionId: string) {
    this.#store.db.prepare('DELETE FROM push_subscriptions WHERE session = ?').run(sessionId)
  }

  isSubscribed(sessionId: string) {
    return this.#targets(sessionId).length > 0
  }

  async test(sessionId: string) {
    const target = this.#targets(sessionId)[0]
    if (target && isQuiet(this.preferences.get(sessionId).settings, Date.now()))
      throw new AgentError('Quiet hours are active. Send a test after they end.', 409)
    return target ? this.#track(this.#deliver(target, 'test')) : false
  }

  async checkDigests() {
    const now = Date.now()
    const pending = this.preferences.prepare(now)
    if (!pending.length) return
    const targets = new Map(this.#targets(null).map((target) => [target.session, target]))
    await this.#track(
      Promise.allSettled(
        pending.map(async (session) => {
          const target = targets.get(session)
          const sent = target && (await this.#deliver(target, 'digest').catch(() => false))
          this.preferences.finishDigest(session, now, Boolean(sent))
        }),
      ),
    )
  }

  #targets(session: string | null) {
    const { db } = this.#store
    const now = Date.now()
    db.prepare(`
      DELETE FROM push_subscriptions WHERE expires <= ?
        OR session IN (SELECT id FROM sessions WHERE expires <= ?)
    `).run(now, now)
    return db
      .prepare(`
      SELECT id, session, endpoint, auth, p256dh FROM push_subscriptions WHERE ? IS NULL OR session = ?
    `)
      .all(session, session) as Target[]
  }

  async #broadcast(notice: Notice, kind: Alert) {
    const targets = this.#targets(null)
    if (!targets.length) return
    // A model proposal commits both notices together. Only alert about the approval.
    if (kind === 'reply' && this.#store.read('thread', notice.id)?.turns.at(-1)?.approvalId) return
    const now = Date.now()
    await Promise.allSettled(
      targets
        .filter((target) => !isQuiet(this.preferences.get(target.session).settings, now))
        .map((target) => this.#deliver(target, kind)),
    )
  }

  async #deliver({ id, endpoint, auth, p256dh }: Target, kind: keyof typeof messages) {
    const tag = 'piteser-' + kind
    const payload = JSON.stringify({
      title: 'Piteser',
      body: messages[kind],
      url:
        kind === 'digest'
          ? '/#inbox'
          : kind === 'board'
            ? '/#board'
            : kind === 'mention'
              ? '/#brief'
              : '/',
      tag,
    })
    try {
      await this.#send({ endpoint, keys: { auth, p256dh } }, payload, {
        ...this.#options,
        topic: tag,
      })
    } catch (error) {
      this.preferences.recordDelivery(id, false)
      if (error instanceof WebPushError && (error.statusCode === 404 || error.statusCode === 410)) {
        // A renewal during delivery has a new row ID, even for the same endpoint.
        this.#store.db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(id)
        return false
      }
      throw new AgentError('The push service could not accept this notification. Try again.', 502)
    }
    this.preferences.recordDelivery(id, true)
    return true
  }

  #track<T>(operation: Promise<T>) {
    this.#pending.add(operation)
    return operation.finally(() => this.#pending.delete(operation))
  }

  async close() {
    clearInterval(this.#timer)
    this.#detach()
    await Promise.allSettled(this.#pending)
  }
}
