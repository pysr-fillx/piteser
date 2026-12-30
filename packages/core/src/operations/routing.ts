import type { DiscussionSummary } from '../board.ts'
import type { SlackRequest, SlackRoute } from '../mentions.ts'
import type { ProjectKey } from '../projects.ts'
import { projectRecipients, specialistProject } from '../specialists.ts'

// Callers supply the current owner's admitted requests only. Display names,
// the posting user and arbitrary links in the text never establish identity.
export function slackConversation(request: SlackRequest) {
  return JSON.stringify([request.teamId, request.appId, request.channelId, request.threadTs])
}

// A number would erase the distinction between adjacent native revisions.
export function slackOrder(value: string) {
  const [seconds = '', fractional = ''] = value.split('.')
  return seconds.padStart(16, '0') + fractional.padEnd(9, '0')
}

// An explicit project can separate two requests before a Board run exists.
// These hints have no authority over credentials, audiences or external actions.
export function slackSubjectProject(text: string): ProjectKey | undefined {
  const subject = text.replace(/<[^>]+>|https?:\/\/\S+/giu, ' ').normalize('NFKC')
  const keys = new Set<ProjectKey | undefined>(projectRecipients(subject).map(specialistProject))
  if (/\bnep[ _-]?2\b/i.test(subject)) keys.add('nep2')
  if (/\bfanvo\b/i.test(subject)) keys.add('fanvo')
  return keys.size === 1 ? [...keys][0] : undefined
}

export function assignedProject(post?: DiscussionSummary) {
  return post?.project ?? post?.assignment?.project
}

export function startsNewWork(text: string) {
  return /^(?:new work\s*:|separate question\b)/iu.test(
    text.replace(/^(?:\s*<@[UW][A-Z0-9]+>\s*)+/u, '').trimStart(),
  )
}

export type SlackSegment = { workId: string; project: ProjectKey | undefined }

// Run at admission. Project evidence from earlier work can separate topics,
// but it cannot select a team for a different participant in the thread.
export function decideSlack(
  request: Pick<SlackRequest, 'id' | 'threadTs' | 'messageTs' | 'text'>,
  previous?: SlackSegment,
): Pick<SlackRoute, 'workId' | 'decision' | 'reason'> {
  const workId = request.id
  if (request.threadTs === request.messageTs) return { workId, decision: 'create', reason: 'root' }
  if (startsNewWork(request.text)) return { workId, decision: 'split', reason: 'explicit' }
  if (!previous) return { workId, decision: 'create', reason: 'missing-root' }
  const project = slackSubjectProject(request.text)
  if (project && previous.project && project !== previous.project)
    return { workId, decision: 'split', reason: 'project' }
  return { workId: previous.workId, decision: 'continue', reason: 'thread' }
}

type Candidate = { request: SlackRequest; project: ProjectKey | undefined }
type Outcome<T> = SlackSegment & {
  members: T[]
  reason: SlackRoute['reason'] | 'legacy'
}

// Never infer an old assignment from whatever arrived later in its thread.
export function slackOutcomes<T extends Candidate>(receipts: T[]) {
  const sources = new Map(receipts.map((entry) => [entry.request.id, entry]))
  const outcomes = new Map<string, Outcome<T>>()
  for (const receipt of receipts) {
    const { request } = receipt
    const route = request.routing
    const owner = route && sources.get(route.workId)
    const valid =
      owner &&
      owner.request.routing?.workId === owner.request.id &&
      slackConversation(owner.request) === slackConversation(request)
    const workId = valid ? owner.request.id : request.id
    let outcome = outcomes.get(workId)
    if (!outcome) {
      outcome = {
        workId,
        reason: valid ? owner.request.routing!.reason : 'legacy',
        project: valid ? (owner.request.routing!.project ?? owner.project) : undefined,
        members: [],
      }
      outcomes.set(workId, outcome)
    }
    outcome.members.push(receipt)
  }
  for (const outcome of outcomes.values()) {
    // Sort only within a saved outcome, for display and delivery priority.
    outcome.members.sort(
      (a, b) =>
        slackOrder(a.request.messageTs).localeCompare(slackOrder(b.request.messageTs)) ||
        a.request.id.localeCompare(b.request.id),
    )
    for (const member of outcome.members)
      outcome.project ??= member.project ?? member.request.routing?.project
  }
  return [...outcomes.values()]
}
