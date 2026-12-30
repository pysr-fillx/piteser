import { replyPriority, type DeliveryCounts } from '@piteser/core/operations/delivery'
import type { IntakeRef } from '@piteser/core/operations/intake'
import {
  replyPageSize,
  type DeliverySummary,
  type ReplyPage,
  type WorkItem,
} from '@piteser/core/operations/work'
import { directAttempts, type DirectReply } from '../../delivery.ts'
import type { Store } from '../../store.ts'
import { ownership, workRefOf } from '../ownership.ts'

type QueuedReply = ReplyPage['rows'][number]
type DirectSource = NonNullable<DeliverySummary['check']>
type Index = Map<WorkItem, QueuedReply[]>

function counts(): DeliveryCounts {
  return { pending: 0, sending: 0, sent: 0, failed: 0, unknown: 0, closed: 0, untracked: 0 }
}

function summary(source: DirectReply['source']): DeliverySummary {
  return { ...counts(), destination: source === 'telegram' ? 'telegram-dm' : 'slack-dm' }
}

// Intake describes this turn alone. A different reply in the same chat
// cannot confirm or disprove delivery of the selected message.
export function directDelivery(
  store: Store,
  ref: IntakeRef,
  source: WorkItem['source'],
  untracked = false,
) {
  if (ref.kind !== 'thread' || !ref.entry || (source !== 'slack' && source !== 'telegram')) return
  const result = summary(source)
  for (const receipt of directAttempts(store, ref.entry)) {
    if (receipt.threadId !== ref.id || receipt.source !== source) return
    if (receipt.assessment) {
      result.closed++
      result.assessment = receipt.assessment
    } else {
      result[receipt.status]++
      if (receipt.status === 'unknown')
        result.check = { kind: 'thread', id: ref.id, entry: ref.entry, revision: receipt.revision }
    }
    return result
  }
  if (!untracked) return
  result.untracked++
  return result
}

function describeChat(item: WorkItem, delivery: DeliverySummary) {
  const channel = item.source === 'telegram' ? 'Telegram' : 'Slack'
  const status = replyPriority.find((key) => delivery[key]) ?? (delivery.closed ? 'closed' : 'sent')
  const detail = {
    sending: 'Sending ' + channel + ' reply',
    failed: channel + ' reply failed',
    unknown: channel + ' delivery unconfirmed',
    sent: channel + ' accepted the reply',
    closed: delivery.sent
      ? delivery.closed + ' checked by owner · ' + delivery.sent + ' confirmed by ' + channel
      : 'Checked by owner · No confirmation from ' + channel,
    untracked: 'Reply generated · Delivery unverified',
    pending: 'Reply pending',
  }[status]
  item.facts.push({ name: 'Direct reply', value: detail })
  // The reply may propose a task. Its outcome says nothing about whether
  // that task was approved or completed. Preserve active review states too.
  if (item.kind === 'thread' && item.status === 'completed') {
    if (status === 'unknown') item.status = 'blocked'
    if (status === 'failed') item.status = 'failed'
    if (status === 'sending') item.status = 'active'
    item.detail = detail
  }
}

function priority(a: QueuedReply, b: QueuedReply) {
  return replyPriority.indexOf(a.status) - replyPriority.indexOf(b.status) || b.at - a.at
}

// Resolve durable receipts before sorting, filtering or paging Work. Never
// use the latest chat alias as an owner or expose a private provider address.
export function describeDeliveries(store: Store, items: WorkItem[]) {
  const index: Index = new Map()
  const tracked = new Set<WorkItem>()
  let owners: ReturnType<typeof ownership> | undefined
  function enqueue(item: WorkItem, row: QueuedReply) {
    const rows = index.get(item)
    if (rows) rows.push(row)
    else index.set(item, [row])
  }
  function direct(
    item: WorkItem,
    source: DirectReply['source'],
    intake: DirectSource,
    status: DirectReply['status'] | 'untracked' | 'closed',
    at: number,
    revision?: number,
  ) {
    const delivery = (item.delivery ??= summary(source))
    delivery[status]++
    item.updatedAt = Math.max(item.updatedAt, at)
    if (status !== 'sent' && status !== 'closed')
      enqueue(item, {
        work: workRefOf(item),
        title: item.title,
        destination: delivery.destination,
        status,
        count: 1,
        at,
        revision,
        intake,
      })
  }

  for (const receipt of directAttempts(store)) {
    const { id, threadId, source, status, updatedAt, revision, assessment } = receipt
    owners ??= ownership(store, items)
    const item = owners.turn(threadId, id)
    if (!item || item.source !== source) continue
    if (item.intake?.id === threadId && item.intake.entry === id) tracked.add(item)
    direct(
      item,
      source,
      { kind: 'thread', id: threadId, entry: id },
      assessment ? 'closed' : status,
      assessment?.at ?? updatedAt,
      revision,
    )
  }
  for (const item of items) {
    const { intake, source } = item
    if (item.kind === 'slack' && item.delivery && intake?.kind === 'slack') {
      const delivery = item.delivery
      const status = replyPriority.find((key) => delivery[key])
      if (status)
        enqueue(item, {
          work: workRefOf(item),
          title: item.title,
          destination: delivery.destination,
          channel: delivery.channel,
          status,
          count: delivery[status],
          at: item.updatedAt,
          intake: { kind: 'slack', id: intake.id },
        })
      continue
    }
    if (
      item.kind === 'thread' &&
      item.status === 'completed' &&
      (source === 'slack' || source === 'telegram') &&
      intake?.kind === 'thread' &&
      intake.entry &&
      !tracked.has(item)
    )
      direct(
        item,
        source,
        { kind: 'thread', id: intake.id, entry: intake.entry },
        'untracked',
        item.updatedAt,
      )
    if (!item.delivery || item.delivery.destination === 'slack-thread') continue
    const first = index.get(item)?.sort(priority)[0]
    if (first?.intake.kind === 'thread')
      item.delivery.check =
        first.status === 'unknown' ? { ...first.intake, revision: first.revision } : first.intake
    describeChat(item, item.delivery)
  }
  return index
}

export function replyPage(index: Index, matches: WorkItem[], offset: number): ReplyPage {
  const totals = counts()
  const keys = Object.keys(totals) as (keyof DeliveryCounts)[]
  const rows: QueuedReply[] = []
  for (const item of matches) {
    if (!item.delivery) continue
    for (const key of keys) totals[key] += item.delivery[key]
    for (const row of index.get(item) ?? []) rows.push(row)
  }
  rows.sort(priority)
  // If a live update removed the last page, show the first page again.
  const start = offset < rows.length ? offset : 0
  return {
    counts: totals,
    offset: start,
    total: rows.length,
    rows: rows.slice(start, start + replyPageSize),
  }
}
