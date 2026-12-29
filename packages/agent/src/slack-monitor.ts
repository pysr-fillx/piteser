import { randomUUID } from 'node:crypto'
import {
  slackMention,
  type SlackCommand,
  type SlackHistory,
  type SlackMention,
  type SlackMentionTransport,
  type Workspace,
} from '@piteser/core'
import { receipt } from './mentions.ts'
import { belongs } from './slack-handoffs.ts'
import { AgentError, type SlackMonitorState, type Store } from './store.ts'

type Account = Pick<SlackMentionTransport, 'teamId' | 'appId' | 'ownerId'>
type Command = Extract<SlackCommand, { type: 'slack.monitor' | 'slack.recover' }>

const interval = 90_000
const liveGrace = 30_000
const overlap = 15_000
const chunk = 6 * 3600_000

// Keep provider errors, response bodies and credentials out of the event log.
function errorCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error && error.code
}

function failure(error: unknown) {
  const code = errorCode(error)
  if (code === 'denied') return 'Check Slack membership and channel read and history permissions.'
  if (code === 'incomplete' || code === 'overflow')
    return 'Slack returned incomplete history. Retrying from the last successful check.'
  if (code === 'rate_limited')
    return 'Slack is rate limiting history reads. Will retry automatically.'
  return 'Slack history is temporarily unavailable. Will retry automatically.'
}

function cooldown(error: unknown) {
  const retry = error && typeof error === 'object' && 'retryAfterMs' in error && error.retryAfterMs
  return typeof retry === 'number' && Number.isFinite(retry) && retry > 0
    ? Math.min(2_147_483_647, Math.ceil(retry))
    : 0
}

export class SlackMonitor {
  private readonly id: string
  private readonly store: Store
  private readonly account: Account
  private readonly history: SlackHistory<AbortSignal>
  private readonly receive: (item: SlackMention) => Promise<void>
  private readonly shutdown: AbortSignal
  private controller = new AbortController()
  private timer: NodeJS.Timeout | undefined
  private readonly running = new Set<Promise<void>>()
  private readonly spans = new Map<string, number>()
  private replaying = false

  constructor(
    store: Store,
    account: Account,
    history: SlackHistory<AbortSignal>,
    shutdown: AbortSignal,
    receive: (item: SlackMention) => Promise<void>,
  ) {
    this.store = store
    this.account = account
    this.id = receipt('monitor', account.teamId, account.appId, account.ownerId)
    this.history = history
    this.shutdown = shutdown
    this.receive = receive
    const state = this.current()
    if (state?.enabled) this.schedule(0)
  }

  private current() {
    return this.store.read('slackMonitor', this.id)
  }

  snapshot(): NonNullable<Workspace['slackMonitoring']> {
    const state = this.current()
    return {
      expected: state?.grant ?? this.id,
      enabled: !!state?.enabled,
      channels: state ? Object.keys(state.through).length : 0,
      ...(state?.checkedAt ? { checkedAt: state.checkedAt } : {}),
      ...(state?.error ? { error: state.error } : {}),
    }
  }

  private signal() {
    return AbortSignal.any([this.shutdown, this.controller.signal])
  }

  async dispatch(key: string, cmd: Command) {
    const state = this.current()
    if (cmd.expected !== (state?.grant ?? this.id))
      throw new AgentError('Slack monitoring changed. Refresh before continuing.', 409)
    if (cmd.type === 'slack.monitor') {
      if (!!state?.enabled === cmd.enabled)
        throw new AgentError('Slack monitoring already changed.', 409)
      this.store.commit(key, {
        type: 'slack.monitor_changed',
        slackMonitor: {
          id: this.id,
          enabled: cmd.enabled,
          changedAt: Date.now(),
          grant: randomUUID(),
          through: {},
        },
      })
      // A late read from a previous grant must not reach the Inbox, even
      // if the owner has since turned monitoring on again.
      clearTimeout(this.timer)
      this.controller.abort()
      this.spans.clear()
      this.controller = new AbortController()
      if (cmd.enabled) this.schedule(0)
      return cmd.enabled ? 'Slack follow-ups enabled.' : 'Slack follow-ups turned off.'
    }
    if (!state?.enabled) throw new AgentError('Enable Slack follow-ups first.', 409)
    if (this.replaying) throw new AgentError('Already checking a Slack message.', 409)
    this.replaying = true
    const signal = this.signal()
    try {
      const { channelId, messageTs, threadTs } = cmd
      const item = await this.history
        .replay({ channelId, messageTs, threadTs }, signal)
        .catch((error: unknown) => {
          throw new AgentError(failure(error), 502)
        })
      if (signal.aborted) throw new AgentError('Slack monitoring changed.', 409)
      if (
        !item ||
        item.threadTs !== threadTs ||
        item.messageTs !== messageTs ||
        !this.valid(item, channelId)
      )
        throw new AgentError('No eligible Slack message at this location.', 404)
      const id = receipt('message', item.teamId, item.appId, channelId, messageTs)
      const exists = !!this.store.read('slackRequest', id)
      if (!exists) await this.receive({ ...item, recovered: true })
      if (signal.aborted) throw new AgentError('Slack monitoring changed.', 409)
      const result = this.store.read('slackRequest', id)
      if (!result || !belongs(result, this.account))
        throw new AgentError('This message is unavailable for review.', 409)
      this.store.commit(key, { type: 'slack.recovery_checked', slackMonitor: this.current()! })
      return exists
        ? 'This request is already in Slack activity.'
        : 'Recovered privately. Review before replying.'
    } finally {
      this.replaying = false
    }
  }

  private valid(item: SlackMention, channelId: string) {
    return (
      slackMention.safeParse(item).success &&
      !!item.observed &&
      item.teamId === this.account.teamId &&
      item.appId === this.account.appId &&
      item.channelId === channelId &&
      item.sender !== 'owner' &&
      item.senderId !== this.account.ownerId
    )
  }

  private schedule(ms: number) {
    if (this.shutdown.aborted) return
    this.timer = setTimeout(() => {
      const state = this.current()
      if (!state?.enabled || this.shutdown.aborted) return
      const signal = this.signal()
      let next = interval
      const run = this.scan(state, signal)
        .then((delay) => {
          next = delay
        })
        .catch(() => {
          // A failed local commit leaves the previous checkpoint in place.
        })
        .finally(() => {
          this.running.delete(run)
          if (!signal.aborted) this.schedule(next)
        })
      this.running.add(run)
    }, ms)
    this.timer.unref()
  }

  private async scan(state: SlackMonitorState, signal: AbortSignal) {
    const now = Date.now()
    // Give live Socket Mode events first claim on direct mentions. An
    // overlapping read is cheap because the Inbox deduplicates channel + ts.
    const end = Math.max(state.changedAt, now - liveGrace)
    let next = interval
    const progress: SlackMonitorState = { ...state, error: undefined }
    try {
      const channels = await this.history.channels(signal)
      signal.throwIfAborted()
      const requests = this.store
        .list('slackRequest')
        .filter((r) => belongs(r, this.account) && r.status !== 'dismissed')
      const previous = Math.max(state.changedAt, (state.checkedAt ?? 0) - liveGrace)
      progress.through = Object.fromEntries(
        channels.map(({ id }) => [id, state.through[id] ?? previous]),
      )
      for (const id of this.spans.keys()) if (!(id in progress.through)) this.spans.delete(id)
      const last = (id: string) => progress.through[id]!
      for (const { id } of channels.sort((a, b) => last(a.id) - last(b.id))) {
        if (last(id) >= end) continue
        const span = this.spans.get(id) ?? chunk
        const since = Math.max(state.changedAt, last(id) - Math.min(overlap, Math.floor(span / 4)))
        const until = Math.min(end, last(id) + span)
        const threads = [
          ...new Set(requests.filter((r) => r.channelId === id).map((r) => r.threadTs)),
        ]
        const recovered = end - last(id) >= interval * 2
        try {
          const items = await this.history.scan(id, { since, until, recovered, threads }, signal)
          signal.throwIfAborted()
          for (const item of items) {
            const time = Math.floor(Number(item.messageTs) * 1000)
            if (!this.valid(item, id) || time < since || time > until)
              throw new Error('Unexpected history result')
            await this.receive(item)
            signal.throwIfAborted()
          }
          progress.through[id] = until
          if (until === end) this.spans.delete(id)
          if (until < end) next = 10_000
        } catch (error) {
          signal.throwIfAborted()
          progress.error = failure(error)
          // A busy channel can overrun Slack's page budget during catch-up.
          // Retry a smaller interval from the same checkpoint and keep that
          // size until caught up. Never advance past an incomplete window.
          if (errorCode(error) === 'overflow' && until - last(id) > 1) {
            this.spans.set(id, Math.floor((until - last(id)) / 2))
            next = 10_000
          }
          if (cooldown(error)) {
            next = Math.max(interval, cooldown(error))
            break
          }
        }
      }
      progress.checkedAt = now
    } catch (error) {
      signal.throwIfAborted()
      progress.error = failure(error)
      next = Math.max(interval, cooldown(error))
    }
    signal.throwIfAborted()
    this.store.commit(null, { type: 'slack.monitor_checked', slackMonitor: progress })
    return next
  }

  async close() {
    clearTimeout(this.timer)
    this.controller.abort()
    await Promise.allSettled(this.running)
  }
}
