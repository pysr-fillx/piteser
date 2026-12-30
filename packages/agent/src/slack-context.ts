import { createHash } from 'node:crypto'
import {
  projectRecipients,
  type ProjectKey,
  type SlackMention,
  type SlackRequest,
  type SlackRoute,
} from '@piteser/core'
import {
  assignedProject,
  decideSlack,
  slackOrder,
  slackOutcomes,
  slackSubjectProject,
  startsNewWork,
  type SlackSegment,
} from '@piteser/core/operations/routing'
import { privateBrief, screenedSlackText } from './slack-decision.ts'
import type { DomainEvent, Store } from './store.ts'

type Stored = SlackRequest & { ownerId: string }
type Peer = { request: Stored; project: ProjectKey | undefined; automatic: boolean }
type Turn = {
  id?: string
  messageTs: string
  text: string | undefined
  project?: ProjectKey | undefined
  recovered?: boolean
  observed?: SlackMention['observed']
}

function fingerprint(observed: NonNullable<SlackMention['observed']>, screened: string) {
  return createHash('sha256')
    .update(JSON.stringify([observed, screened]))
    .digest('hex')
}

function conversation(store: Store, current: Stored): Peer[] {
  const rows = store.db
    .prepare(`
    SELECT id FROM entities WHERE kind='slackRequest'
      AND data->>'teamId'=? AND data->>'appId'=? AND data->>'ownerId'=?
      AND data->>'channelId'=? AND data->>'threadTs'=?
  `)
    .all(current.teamId, current.appId, current.ownerId, current.channelId, current.threadTs)
  if (!rows.length) return []
  const posts = new Map(
    store.discussions(rows.map((row) => 'brief-' + row.id)).map((post) => [post.id, post]),
  )
  return rows
    .map((row) => {
      const request = store.read('slackRequest', String(row.id))!
      const post = posts.get('brief-' + request.id)
      return { request, project: assignedProject(post), automatic: !!post?.fromSlack }
    })
    .sort((a, b) => slackOrder(a.request.messageTs).localeCompare(slackOrder(b.request.messageTs)))
}

// A late root can explain provisional inbox items. Record that correction
// with the new receipt, never by regrouping assignments in a dashboard read.
function unassignedCorrections(
  store: Store,
  peers: Peer[],
  current: Stored,
  route: SlackRoute,
): DomainEvent[] {
  const later = peers.filter(
    ({ request }) => slackOrder(request.messageTs) > slackOrder(current.messageTs),
  )
  if (!later.length) return []
  const locked = new Set(
    store.db
      .prepare(`
    SELECT DISTINCT entity FROM events
      WHERE type IN ('slack.decision_requested', 'slack.delegation_requested',
        'slack.research_requested', 'discussion.created', 'slack.reply_claimed')
      AND entity IN (SELECT value FROM json_each(?))
  `)
      .all(JSON.stringify(peers.flatMap(({ request }) => [request.id, 'brief-' + request.id])))
      .map((row) => String(row.entity)),
  )
  for (const { request } of peers) {
    if (
      locked.has(request.id) ||
      locked.has('brief-' + request.id) ||
      request.status !== 'pending'
    ) {
      locked.add(request.id)
      if (request.routing) locked.add(request.routing.workId)
    }
  }
  const corrections: DomainEvent[] = []
  let segment: SlackSegment = { workId: route.workId, project: route.project }
  for (const { request } of later) {
    const saved = request.routing
    if (!saved || locked.has(request.id) || saved.decision === 'hold') {
      if (saved?.workId === request.id || !saved) break
      continue
    }
    const next = decideSlack(request, segment)
    if (next.workId !== saved.workId || next.reason !== saved.reason) {
      corrections.push({
        type: 'slack.decided',
        slackRequest: { ...request, routing: { ...saved, ...next } },
      })
    }
    segment = {
      workId: next.workId,
      project: saved.project ?? (next.decision === 'continue' ? segment.project : undefined),
    }
  }
  return corrections
}

function earlierTurns(mention: SlackMention, members: Peer[], peers: Peer[]): Turn[] | undefined {
  const sameAuthor = (item: SlackRequest) =>
    item.sender === mention.sender && item.senderId === mention.senderId
  // A history read may include an earlier request outside the admitted
  // window. Never reintroduce an absent or changed message from local state.
  if (mention.observed && mention.historyContext) {
    const known = new Map(peers.map((peer) => [peer.request.messageTs, peer]))
    // A timestamp identifies the post, not its contents. Verify every
    // history-only contribution to this author's work before considering
    // later messages or falling back to a previous assignment's project.
    const expected = new Map<string, SlackRoute['context'][number]>()
    for (const { request } of members) {
      if (!sameAuthor(request)) continue
      for (const ref of request.routing?.context ?? []) {
        if (ref.id) continue
        const previous = expected.get(ref.messageTs)
        if (!ref.fingerprint || (previous && previous.fingerprint !== ref.fingerprint)) return
        expected.set(ref.messageTs, ref)
      }
    }
    const first = members[0]?.request
    const start = slackOrder(
      first?.routing?.context[0]?.messageTs ?? first?.messageTs ?? mention.threadTs,
    )
    const turns: Turn[] = []
    for (const entry of mention.historyContext) {
      const order = slackOrder(entry.messageTs)
      if (order < start || order >= slackOrder(mention.messageTs)) continue
      const peer = known.get(entry.messageTs)
      if (peer && !members.includes(peer)) continue
      const source = peer?.request
      const verified =
        !source ||
        (sameAuthor(source) &&
          !source.agentQuestion &&
          source.status !== 'dismissed' &&
          source.routing?.decision !== 'hold' &&
          source.text === entry.text)
      const saved = expected.get(entry.messageTs)
      if (saved) {
        const text = verified && entry.text && screenedSlackText(entry.text)
        if (!text || saved.fingerprint !== fingerprint(entry.observed, text)) return
        expected.delete(entry.messageTs)
      }
      turns.push({
        messageTs: entry.messageTs,
        observed: entry.observed,
        ...(source ? { id: source.id } : {}),
        text: verified ? entry.text : undefined,
        project: peer?.project,
        recovered: !!saved,
      })
    }
    if (expected.size) return
    const observed = new Set(turns.map((turn) => turn.messageTs))
    for (const { request } of members) {
      if (sameAuthor(request) && !observed.has(request.messageTs))
        turns.push({ messageTs: request.messageTs, text: undefined })
    }
    return turns.sort((a, b) => slackOrder(a.messageTs).localeCompare(slackOrder(b.messageTs)))
  }
  // Direct bot replies have their own single-question grant and evidence.
  if (mention.sender === 'bot') return []
  return liveTurns(
    members.filter(({ request }) => sameAuthor(request)),
    peers,
  )
}

// A scope correction can be visible only in the history read of a later
// assignment. Restore each such contribution once, alongside the admitted
// messages, in native order. Never use a whole compound brief as one turn.
function liveTurns(members: Peer[], peers: Peer[]): Turn[] | undefined {
  const known = new Set(peers.map(({ request }) => request.messageTs))
  const turns = new Map<string, Turn>()
  for (const { request, automatic, project } of members) {
    const eligible =
      automatic &&
      request.intent === 'investigate' &&
      !request.agentQuestion &&
      request.status !== 'dismissed' &&
      request.text.length <= 4000
    const refs = request.routing?.context ?? []
    if (request.followupContext && !refs.length) return
    for (const ref of refs) {
      const { messageTs, excerpt } = ref
      const old = turns.get(messageTs)
      if (ref.id) {
        if (!old?.text || old.id !== ref.id) return
        continue
      }
      if (
        !eligible ||
        !request.followupContext ||
        !excerpt ||
        slackOrder(messageTs) < slackOrder(request.threadTs) ||
        slackOrder(messageTs) >= slackOrder(request.messageTs)
      )
        return
      const text = request.followupContext.slice(excerpt.start, excerpt.end)
      if (
        !text ||
        text !== screenedSlackText(text) ||
        ref.fingerprint !== fingerprint(excerpt.observed, text)
      )
        return
      if (old) {
        if (
          !old.text ||
          screenedSlackText(old.text) !== text ||
          (old.observed && old.observed !== excerpt.observed)
        )
          return
      } else {
        // A known receipt outside this sender's active segment cannot be
        // brought back by a reference saved before a late split.
        if (known.has(messageTs)) return
        turns.set(messageTs, { messageTs, text, observed: excerpt.observed, recovered: true })
      }
    }
    turns.set(request.messageTs, {
      id: request.id,
      messageTs: request.messageTs,
      project,
      text: eligible ? request.text : undefined,
    })
  }
  return [...turns.values()].sort((a, b) =>
    slackOrder(a.messageTs).localeCompare(slackOrder(b.messageTs)),
  )
}

// Only approved, screened sender text enters private research. Never copy
// previous grants, replies, directory labels, project reports or model output.
function selectContext(
  mention: SlackMention,
  current: ProjectKey | undefined,
  turns: Turn[] | undefined,
): {
  earlier?: string
  project?: ProjectKey | undefined
  hold?: 'context-limit' | 'unavailable'
  context?: SlackRoute['context']
  boundary?: 'explicit' | 'project' | undefined
} {
  if (!turns) return { hold: 'unavailable' }
  const selected: string[] = []
  const context: SlackRoute['context'] = []
  let offset = 0
  let project: ProjectKey | undefined
  let gap = false
  let boundary: 'explicit' | 'project' | undefined
  for (const turn of turns) {
    // The new segment was absent from the journal. Replies already
    // assigned to the old work retain that owner and cannot route this one.
    if (boundary && turn.id) continue
    const text = turn.text && screenedSlackText(turn.text)
    const subject = text ? (slackSubjectProject(text) ?? turn.project) : undefined
    if (!text || startsNewWork(text) || (subject && project && subject !== project)) {
      // An exact replay may discover a new goal outside the admitted
      // window. Its text can explain this receipt but cannot own it.
      if (text && !turn.id && !turn.recovered)
        boundary = startsNewWork(text) ? 'explicit' : 'project'
      selected.length = context.length = 0
      offset = 0
      project = undefined
      gap = !text
    }
    if (!text) continue
    project ??= subject
    selected.push(text)
    if (turn.id) context.push({ id: turn.id, messageTs: turn.messageTs })
    else if (turn.observed)
      context.push({
        messageTs: turn.messageTs,
        fingerprint: fingerprint(turn.observed, text),
        excerpt: { observed: turn.observed, start: offset, end: offset + text.length },
      })
    else return { hold: 'unavailable' }
    offset += text.length + 2
  }
  if (current && project && current !== project) return {}
  if (gap) return current ? {} : { hold: 'unavailable' }
  // Older adapters carried one already verified message without a native
  // reference. Keep supporting that private input but never invent a link.
  if (!turns.length && !mention.historyContext && mention.observed && mention.followupContext) {
    const legacy = screenedSlackText(mention.followupContext)
    if (legacy) {
      project = slackSubjectProject(legacy)
      if (!current || !project || current === project) selected.push(legacy)
    }
  }
  if (!selected.length) return {}
  const earlier = selected.join('\n\n')
  if (earlier.length > 4000 || context.length > 32) return { hold: 'context-limit' }
  const brief = privateBrief({ ...mention, followupContext: earlier })
  if (!brief?.earlier) return { hold: 'context-limit' }
  return { earlier: brief.earlier, project, context, boundary }
}

export function coordinateSlack(
  store: Store,
  request: Stored,
  mention: SlackMention,
  classify: boolean,
) {
  const peers = conversation(store, request)
  const before = peers.filter(
    ({ request: prior }) => slackOrder(prior.messageTs) < slackOrder(request.messageTs),
  )
  // Use the latest saved segment start, not the latest message. A completed
  // reply after a late split still belongs to its original segment.
  const groups = slackOutcomes(before)
  const latest = groups.at(-1)
  const active = latest?.reason === 'legacy' ? undefined : latest
  const subject = slackSubjectProject(request.text)
  const routing: SlackRoute = {
    ...decideSlack(request, active),
    ...(subject ? { project: subject, projectSource: 'message' as const } : {}),
    context: [],
  }
  let earlier: string | undefined
  if (
    classify &&
    (routing.decision === 'continue' ||
      routing.reason === 'missing-root' ||
      (routing.reason === 'root' && mention.followupContext))
  ) {
    const turns = earlierTurns(mention, active?.members ?? [], before)
    const context = selectContext(mention, subject, turns)
    earlier = context.earlier
    routing.context = context.context ?? []
    if (context.boundary && routing.decision === 'continue') {
      routing.workId = request.id
      routing.decision = 'split'
      routing.reason = context.boundary
    }
    if (context.hold) {
      routing.workId = request.id
      routing.decision = 'hold'
      routing.reason = context.hold
    } else if (!subject && context.project) {
      routing.project = context.project
      routing.projectSource = 'context'
    }
  }
  const channel = request.channelLabel && slackSubjectProject(request.channelLabel)
  if (
    !routing.project &&
    channel &&
    routing.decision !== 'hold' &&
    !projectRecipients(request.text).length
  ) {
    routing.project = channel
    routing.projectSource = 'channel'
  }
  return { routing, earlier, corrections: unassignedCorrections(store, peers, request, routing) }
}

// Include the owner's first manual project selection in the same transaction
// as the brief. A later round or a reused brief ID cannot move earlier work.
export function assignSlackProject(
  store: Store,
  request: Stored,
  project: ProjectKey,
): DomainEvent[] {
  const saved = request.routing
  if (
    !saved ||
    saved.projectSource === 'assignment' ||
    request.status !== 'pending' ||
    store.db
      .prepare(`
      SELECT 1 FROM events WHERE
        (entity=? AND type IN ('slack.decision_requested','slack.delegation_requested','slack.research_requested','slack.reply_claimed'))
        OR (entity=? AND type='discussion.started') LIMIT 1
    `)
      .get(request.id, 'brief-' + request.id)
  )
    return []
  const peers = conversation(store, request)
  const owner = peers.find((peer) => peer.request.id === saved.workId)
  const previous = owner?.request.routing?.project ?? owner?.project
  const split = previous && previous !== project && saved.workId !== request.id
  const routing: SlackRoute = {
    ...saved,
    ...(split ? ({ workId: request.id, decision: 'split', reason: 'project' } as const) : {}),
    project,
    projectSource: 'assignment',
  }
  return [
    { type: 'slack.decided', slackRequest: { ...request, routing } },
    ...unassignedCorrections(store, peers, request, routing),
  ]
}
