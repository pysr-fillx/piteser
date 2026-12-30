import { informationalFollowup, type SlackRequest } from '@piteser/core'
import { slackOutcomes } from '@piteser/core/operations/routing'
import type { WorkItem, WorkStatus, DeliverySummary } from '@piteser/core/operations/work'

export type SlackReceipt = { request: SlackRequest; item: WorkItem }

// The item leads to the most urgent outstanding receipt, breaking ties in
// favor of the latest native message. A successful delivery must never hide
// an unconfirmed attempt, a failed handoff or another unanswered request.
const priority: WorkStatus[] = [
  'blocked',
  'failed',
  'review',
  'active',
  'ready',
  'completed',
  'cancelled',
]
const labels: Record<WorkStatus, string> = {
  blocked: 'blocked',
  failed: 'failed',
  review: 'awaiting review',
  active: 'in progress',
  ready: 'queued',
  completed: 'completed',
  cancelled: 'dismissed',
}
const routes = {
  root: 'Started at the Slack thread root.',
  'missing-root': 'Started at the first retained reply. The thread root is unavailable.',
  explicit: 'The sender explicitly requested separate work in this thread.',
  project: 'The assignment belongs to a different project in this thread.',
  thread: 'Continued the current work in this thread.',
  'context-limit': 'The earlier scope exceeds the private context limit. Review required.',
  unavailable: 'The earlier scope could not be verified. Review required.',
  legacy: 'The original routing decision is unavailable. Shown separately.',
}

export function groupSlack(receipts: SlackReceipt[]): WorkItem[] {
  const scoped = receipts.map(({ request, item }) => ({ request, item, project: item.project }))
  return slackOutcomes(scoped).map(({ workId, members, reason, project }) => {
    const first = members.find(({ request }) => request.id === workId)!.item
    const aliases: WorkItem['aliases'] = []
    const agents = new Map<string, WorkItem['agents'][number]>()
    const { channelLabel, channelId } = members[0]!.request
    const delivery: DeliverySummary = {
      destination: 'slack-thread',
      channel: channelLabel ? '#' + channelLabel : channelId,
      pending: 0,
      sending: 0,
      sent: 0,
      failed: 0,
      unknown: 0,
      closed: 0,
      untracked: 0,
    }
    const counts = new Map<WorkStatus, number>()
    let focus = first
    let createdAt = first.createdAt
    let updatedAt = first.updatedAt
    for (const { item, request } of members) {
      if (
        request.status === 'dismissed' ||
        request.assessment ||
        (request.status === 'pending' && informationalFollowup(request))
      )
        delivery.closed++
      else delivery[request.status]++
      if (item !== first) aliases.push({ kind: item.kind, id: item.id })
      aliases.push(...item.aliases)
      for (const person of item.agents) agents.set(person.id, person)
      counts.set(item.status, (counts.get(item.status) ?? 0) + 1)
      if (priority.indexOf(item.status) <= priority.indexOf(focus.status)) focus = item
      createdAt = Math.min(createdAt, item.createdAt)
      updatedAt = Math.max(updatedAt, item.updatedAt)
    }
    const continuation = members.length > 1 ? ' Replies share the saved work reference.' : ''
    const facts = [{ name: 'Routing', value: routes[reason] + continuation }]
    if (members.length > 1) {
      const states = priority
        .filter((status) => counts.has(status))
        .map((status) => counts.get(status) + ' ' + labels[status])
      facts.push({ name: 'Messages', value: states.join(' · ') })
    }
    return {
      ...first,
      delivery,
      aliases,
      agents: Array.from(agents.values()),
      project,
      createdAt,
      updatedAt,
      status: focus.status,
      review: focus.review,
      intake: focus.intake,
      detail: members.length === 1 ? focus.detail : members.length + ' messages · ' + focus.detail,
      facts: [...facts, ...focus.facts],
    }
  })
}
