import { slackDisplayText, type Schedule, type SlackRequest } from '@piteser/core'
import { slackConversation as conversationKey, slackOrder } from '@piteser/core/operations/routing'
import { visibleCommands, visibleSources } from './projection.ts'
import { commandIntake } from '../task-commands.ts'
import {
  contextSize,
  intakePageSize,
  scheduleEntry,
  type Arrival,
  type ContextSource,
  type IntakeCursor,
  type IntakeDetail,
  type IntakeQuery,
  type IntakeRef,
  type IntakeResult,
  type IntakeRouting,
} from '@piteser/core/operations/intake'
import { triggeringWork } from './triggers.ts'
import { projectWork, workReferences } from './work.ts'
import { directDelivery } from './work/delivery.ts'
import { ownership, scopeKey, workRefOf } from './ownership.ts'
import type { Agent } from '../index.ts'

type Observation = Omit<IntakeDetail, 'context'>
type Entry = IntakeDetail['context']['entries'][number]

function clip(text: string, length: number) {
  return text.length > length ? text.slice(0, length - 1).toWellFormed() + '…' : text
}

function preview(text: string) {
  return clip(text.replace(/\s+/gu, ' ').trim(), 180)
}

function slackObservation(request: SlackRequest): Observation {
  const {
    id,
    teamId,
    appId,
    channelId,
    threadTs,
    messageTs,
    senderId,
    sender,
    observed,
    recovered,
    text,
  } = request
  const message = slackDisplayText(text, request.userLabels)
  const postedAt = Number(messageTs) * 1000
  return {
    item: {
      ref: { kind: 'slack', id },
      source: 'slack',
      role: messageTs === threadTs ? 'root' : 'reply',
      sender: request.senderLabel || senderId,
      location: '#' + (request.channelLabel || channelId),
      at: request.createdAt,
      postedAt: postedAt <= 8.64e15 ? postedAt : undefined,
      preview: preview(message) || 'Mention without text',
      status: request.deciding ? 'classifying' : request.status,
    },
    origin: {
      kind: 'slack',
      teamId,
      appId,
      channelId,
      messageTs,
      threadTs,
      senderId,
      sender,
      observed,
      recovered,
      text,
    },
    message,
    response: request.status === 'sent' ? request.reply : undefined,
    reason: clip(request.reason, 600),
  }
}

function* slackConversation(agent: Agent, ref: IntakeRef) {
  const { byId, threads } = visibleSources(agent)
  const target = byId.get(ref.id)
  if (!target || ref.entry) return
  const key = conversationKey(target)
  for (const request of threads.get(key) ?? []) yield slackObservation(request)
}

// A saved decision is evidence about this message. It never grants access
// to a source, nor can a later arrival replace a history-only observation.
function routingFor(
  byId: ReadonlyMap<string, SlackRequest>,
  request: SlackRequest,
  rows: Entry[],
  ownerId: string | undefined,
): IntakeRouting {
  const route = request.routing
  if (!route) return { decision: 'unknown' }
  const { decision, reason, project, projectSource } = route
  const workUnavailable = ownerId !== route.workId
  const context = (decision === 'hold' ? [] : route.context).map((ref): ContextSource => {
    const order = slackOrder(ref.messageTs)
    if (order < slackOrder(request.threadTs) || order >= slackOrder(request.messageTs))
      return { kind: 'unavailable' }
    if (!ref.id) return { kind: 'history' }
    const previous = byId.get(ref.id)
    const index = rows.findIndex((row) => row.ref.id === ref.id)
    if (
      index < 0 ||
      !previous ||
      ref.fingerprint ||
      ref.excerpt ||
      previous.messageTs !== ref.messageTs ||
      previous.sender !== request.sender ||
      previous.senderId !== request.senderId ||
      previous.routing?.workId !== route.workId ||
      previous.routing.decision === 'hold' ||
      previous.agentQuestion ||
      previous.status === 'dismissed'
    )
      return { kind: 'unavailable' }
    const row = rows[index]!
    return {
      kind: 'receipt',
      ref: { kind: 'slack', id: previous.id },
      role: previous.messageTs === previous.threadTs ? 'root' : 'reply',
      position: index + 1,
      at: row.postedAt ?? row.at,
    }
  })
  // An older adapter supplied a single screened message without a native ID.
  if (decision !== 'hold' && !context.length && request.followupContext)
    context.push({ kind: 'history' })
  return {
    decision,
    reason,
    project,
    projectSource,
    context,
    ...(workUnavailable ? { workUnavailable: true } : {}),
  }
}

// Older databases can contain private turns inside a channel thread. A
// unique matching run receipt is needed to attribute a turn to that channel.
// Read projected fields from the original data so deletion is immediate.
function* chats(agent: Agent, threadId?: string): Generator<Observation> {
  const hidden = agent.scope.hiddenThreads()
  if (threadId && hidden.has(threadId)) return
  const query = agent.store.db.prepare(`
    SELECT e.id AS threadId, e.data ->> 'source' AS source,
      t.value ->> 'id' AS turnId, t.value ->> 'createdAt' AS createdAt,
      t.value ->> 'prompt' AS prompt, t.value ->> 'status' AS status,
      d.data ->> 'status' AS delivery,
      t.value ->> 'provider' AS provider, t.value ->> 'model' AS model,
      t.value ->> 'botName' AS botName, json_array_length(t.value,'$.attachments') AS attachments,
      ${threadId ? "substr(t.value ->> 'reply',1,6001)" : 'NULL'} AS reply
    FROM entities e JOIN json_each(e.data, '$.turns') t
    JOIN events s ON s.command = (e.data ->> 'source') || ':' || (t.value ->> 'id')
      AND s.entity=e.id AND s.type='run.started'
    LEFT JOIN entities d ON d.kind='directReply' AND d.id=t.value ->> 'id'
      AND (d.data ->> 'threadId')=e.id AND (d.data ->> 'source')=(e.data ->> 'source')
    WHERE e.kind='thread' ${threadId ? 'AND e.id=?' : ''}
      AND NOT EXISTS (SELECT 1 FROM events other
        WHERE other.entity=e.id AND other.type='run.started' AND other.command!=s.command
          AND other.command IN ('web:' || (t.value ->> 'id'), 'slack:' || (t.value ->> 'id'),
            'telegram:' || (t.value ->> 'id')))
    ${threadId ? 'ORDER BY t.key' : ''}
  `)
  for (const row of query.iterate(...(threadId ? [threadId] : []))) {
    if (hidden.has(String(row.threadId))) continue
    const { source, provider } = row
    if (source !== 'web' && source !== 'slack' && source !== 'telegram') continue
    if (provider !== 'cod' && provider !== 'codeo' && provider !== 'claude') continue
    const prompt = String(row.prompt)
    const id = String(row.threadId)
    const turnId = String(row.turnId)
    const attachmentCount = Number(row.attachments ?? 0)
    yield {
      item: {
        ref: { kind: 'thread', id, entry: turnId },
        source,
        role: source === 'web' ? 'chat' : 'dm',
        location:
          (source === 'web' ? 'Private chat' : 'Owner DM') + ' · ' + (row.botName || 'Piteser'),
        sender: 'You',
        at: Number(row.createdAt),
        preview:
          preview(prompt) ||
          (attachmentCount === 1 ? '1 attachment' : attachmentCount + ' attachments'),
        status: String(row.delivery ?? row.status),
      },
      origin: {
        kind: 'thread',
        threadId: id,
        turnId,
        prompt,
        attachmentCount,
        provider,
        model: String(row.model),
      },
      message: prompt,
      response: row.reply ? clip(String(row.reply), 6000) : undefined,
      reason:
        source !== 'web' && row.status === 'completed'
          ? row.delivery === 'sent'
            ? 'The messaging service accepted the reply.'
            : row.delivery === 'unknown'
              ? 'Delivery is unconfirmed. Check the destination. The provider may have accepted this reply.'
              : row.delivery === 'failed'
                ? 'The messaging service rejected the reply.'
                : row.delivery === 'sending'
                  ? 'Waiting for confirmation.'
                  : 'The reply was generated. No delivery receipt is available.'
          : undefined,
    }
  }
}

function* commands(agent: Agent, threadId?: string): Generator<Observation> {
  for (const receipt of visibleCommands(agent).byTask.values()) {
    if (threadId && receipt.threadId !== threadId) continue
    const { source, recipient, requestId, title, at } = receipt
    const message = (recipient ? 'delegate ' + recipient.name : 'task') + ' ' + title
    yield {
      item: {
        ref: commandIntake(receipt),
        source,
        role: 'command',
        sender: 'You',
        location: 'Owner DM',
        at,
        preview: preview(message),
        status: 'accepted',
      },
      origin: {
        kind: 'command',
        command: recipient ? 'delegate' : 'task',
        threadId: receipt.threadId,
        requestId,
        botId: recipient?.id,
        botName: recipient?.name,
      },
      message,
    }
  }
}

const triggerNames = { clock: 'Timer', event: 'Event', manual: 'Manual check', catchup: 'Catch-up' }
const outcomes = {
  started: 'Private research started automatically.',
  running: 'The previous run was still active. No duplicate was started.',
  prepared: 'A private brief was prepared.',
  pending: 'An earlier brief was still waiting.',
  unavailable: 'The workflow was unavailable.',
}

function* checks(rule: Schedule): Generator<Observation> {
  for (let index = rule.history.length - 1; index >= 0; index--) {
    const check = rule.history[index]!
    const message = check.deferred
      ? (check.deferred === 'capacity' ? 'The agent was busy.' : 'A model was unavailable.') +
        ' A private brief is waiting for review.'
      : outcomes[check.outcome]
    yield {
      item: {
        ref: { kind: 'schedule', id: rule.id, entry: scheduleEntry(rule.history, index) },
        source: 'schedule',
        role: 'check',
        location: rule.title,
        sender: triggerNames[check.reason],
        at: check.at,
        preview: message,
        status: check.outcome,
      },
      origin: { kind: 'schedule', scheduleId: rule.id, workflowId: rule.workflowId, ...check },
      message,
    }
  }
}

function* arrivals(agent: Agent): Generator<Observation> {
  for (const request of visibleSources(agent).requests) yield slackObservation(request)
  for (const rule of agent.store.list('schedule')) yield* checks(rule)
  yield* commands(agent)
  yield* chats(agent)
}

function* conversation(agent: Agent, ref: IntakeRef) {
  if (ref.kind === 'slack') yield* slackConversation(agent, ref)
  else if (ref.kind === 'thread') yield* chats(agent, ref.id)
  else if (ref.kind === 'command') yield* commands(agent, ref.id)
  else {
    const rule = agent.store.read('schedule', ref.id)
    if (rule) yield* checks(rule)
  }
}

function inspect(agent: Agent, ref: IntakeRef): IntakeDetail | null {
  const rows: Entry[] = []
  let selected: Observation | undefined
  let index = -1
  for (const observation of conversation(agent, ref)) {
    const { item, response } = observation
    if (item.ref.id === ref.id && (!ref.entry || item.ref.entry === ref.entry)) {
      selected = observation
      index = rows.length
    }
    rows.push({ ...item, response: response ? preview(response) : undefined })
  }
  if (!selected) return null
  const start = Math.max(
    0,
    Math.min(index - Math.floor(contextSize / 2), rows.length - contextSize),
  )
  const items = projectWork(agent)
  const { kind, id, entry } = selected.item.ref
  const owner =
    kind === 'schedule' || kind === 'command'
      ? items.find(
          (work) =>
            work.intake?.kind === kind && work.intake.id === id && work.intake.entry === entry,
        )
      : kind === 'slack'
        ? workReferences(agent).get(scopeKey(kind, id))
        : ownership(agent.store, items).turn(id, entry ?? '')
  // A thread can contain several outcomes. Only label the requests that
  // belong to this work. A reply to another outcome keeps its native place.
  const entries = rows.slice(start, start + contextSize)
  if (selected.origin.kind === 'slack') {
    // The public workspace projection omits raw events. Fetch these two
    // fields only after authorizing the exact selected projection above.
    const source = agent.store.read('slackRequest', id)
    if (!source) return null
    selected.origin.originalText = source.originalText
    selected.origin.eventId = source.eventId
    const { byId } = visibleSources(agent)
    selected.routing = routingFor(byId, source, rows, owner?.id)
    const references = workReferences(agent)
    for (const row of entries) {
      const route = byId.get(row.ref.id)?.routing
      if (
        !route ||
        route.decision === 'hold' ||
        references.get(scopeKey('slack', row.ref.id))?.id !== route.workId
      )
        continue
      row.relation =
        route.workId !== owner?.id ? 'other' : route.decision === 'continue' ? 'continued' : 'start'
    }
  }
  const delivery =
    owner &&
    (owner.kind === 'slack'
      ? owner.delivery
      : directDelivery(
          agent.store,
          selected.item.ref,
          selected.item.source,
          owner.kind === 'thread' && selected.item.status === 'completed',
        ))
  return {
    ...selected,
    reason: delivery?.assessment
      ? (delivery.assessment.observation === 'found'
          ? 'You found the reply at its destination.'
          : 'You did not find the reply at its destination.') +
        ' The provider did not confirm delivery.'
      : selected.reason,
    work: owner && workRefOf(owner),
    triggeredBy:
      selected.origin.kind === 'schedule'
        ? triggeringWork(agent.store, workReferences(agent), selected.origin.sourceRevision)
        : undefined,
    assignment: owner && {
      status: owner.status,
      agents: owner.agents,
      delivery,
    },
    context: {
      total: rows.length,
      start,
      entries,
      root: rows.find((row) => row.role === 'root')?.ref,
      previous: rows[start - 1]?.ref,
      next: rows[start + contextSize]?.ref,
    },
  }
}

function compare(a: IntakeCursor, b: IntakeCursor) {
  if (a.at !== b.at) return b.at - a.at
  for (const key of ['kind', 'id', 'entry'] as const) {
    const left = a.ref[key] ?? ''
    const right = b.ref[key] ?? ''
    if (left !== right) return left > right ? -1 : 1
  }
  return 0
}

function matches({ item, origin, message }: Observation, needle: string) {
  const fields = [item.sender, item.location, item.ref.id, item.ref.entry, message]
  if (origin.kind === 'slack')
    fields.push(origin.channelId, origin.senderId, origin.messageTs, origin.threadTs, origin.text)
  if (origin.kind === 'schedule') fields.push(origin.workflowId, origin.reason)
  return fields.some((field) => field?.toLowerCase().includes(needle))
}

export function readIntake(agent: Agent, input: IntakeQuery): IntakeResult {
  if ('focus' in input) return { view: 'source', detail: inspect(agent, input.focus) }
  const needle = input.search?.toLowerCase()
  const counts = { slack: 0, web: 0, telegram: 0, schedule: 0 }
  const entries: Arrival[] = []
  // Retain only the requested page (plus a single lookahead), never a
  // second transcript or a copy of every matching private prompt.
  for (const observation of arrivals(agent)) {
    if (input.role && observation.item.role !== input.role) continue
    if (needle && !matches(observation, needle)) continue
    const { item } = observation
    counts[item.source]++
    if (input.source && input.source !== item.source) continue
    if (input.after && compare(item, input.after) <= 0) continue
    const position = entries.findIndex((other) => compare(item, other) < 0)
    entries.splice(position < 0 ? entries.length : position, 0, item)
    if (entries.length > intakePageSize + 1) entries.pop()
  }
  if (entries.length <= intakePageSize) return { view: 'feed', entries, counts }
  entries.pop()
  const { at, ref } = entries.at(-1)!
  return { view: 'feed', entries, counts, next: { at, ref } }
}
