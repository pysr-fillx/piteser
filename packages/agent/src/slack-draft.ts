import { boardTakeaway, slackReplyLimit, type SlackRequest } from '@piteser/core'
import { z } from 'zod'
import { apiBrief } from './api-brief.ts'
import { checkText } from './patch-workspaces.ts'
import { privateFollowup } from './slack-decision.ts'
import type { DomainEvent, Store } from './store.ts'

export function asksForSilence(text: string) {
  // A complaint about an unanswered request isn't a request for silence.
  const body = text
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .replace(
      /\b(?:have|had|got|received|seen|heard|there (?:is|was|has been)) (?:still )?no (?:repl(?:y|ies)|responses?|answers?)\b(?! (?:is |was )?(?:needed|necessary|required|wanted|please|expected|permitted|allowed|requested))/giu,
      'unanswered',
    )
  return /\b(?:no (?:repl(?:y|ies)|responses?|answers?)|(?:no need to|do not|don['’]t|never|please avoid) (?:respond|reply|answer|send|post)|keep (?:this|it) private|stay silent)\b|ไม่ต้องตอบ/iu.test(
    body,
  )
}

export function researchReply(request: SlackRequest) {
  return request.intent === 'investigate' && (privateFollowup(request) || !!apiBrief(request.text))
}

// Only a deliberately separate, bounded plain-text reply may enter the owner
// editor. An ordinary report (including one from an older provider) stays private.
const draft = z.strictObject({
  summary: z.string().trim().min(1).max(4000),
  reply: z.string().trim().max(slackReplyLimit),
})
export function readDraft(body: string) {
  try {
    const { summary, reply } = draft.parse(JSON.parse(body))
    const report = { body: summary, takeaway: boardTakeaway(summary) }
    if (
      !reply ||
      /[<>`\p{Cf}]|\*\*|(?:^|\s)@(?:here|channel|everyone)\b|https?:\/\/|(?:^|\s)(?:\/Users|\/home|\/tmp|\/System)\/|\.[cm]?[jt]sx?:\d+/iu.test(
        reply,
      )
    )
      return { report }
    checkText(reply)
    return { report, suggestion: reply }
  } catch {
    return {
      report: {
        body: 'No usable draft was returned. Review the specialist reports.',
        takeaway: 'No usable draft was returned.',
      },
    }
  }
}

// Commit the draft with the completed Board turn. It cannot enter the
// automatic-send path, even under a current workspace grant.
export function draftReview(
  store: Store,
  id: string,
  version: number,
  suggestion?: string,
): DomainEvent[] {
  const request = store.read('slackRequest', id)
  if (
    !request ||
    request.status !== 'pending' ||
    request.version !== version ||
    !researchReply(request)
  )
    return []
  return [
    {
      type: 'slack.review_requested',
      slackRequest: {
        ...request,
        deciding: false,
        suggestion,
        version: version + 1,
        updatedAt: Date.now(),
        reason: suggestion
          ? 'Research complete. Check the suggested reply before sending.'
          : 'Research complete. Review the reports and write a reply.',
      },
    },
  ]
}
