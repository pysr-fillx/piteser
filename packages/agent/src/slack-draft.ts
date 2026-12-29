import { boardTakeaway, projectRecipients, slackReplyLimit, type SlackRequest } from '@piteser/core'
import { z } from 'zod'
import { apiBrief } from './api-brief.ts'
import { isCupQuestion } from './maintainer-github.ts'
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

export function verificationQuestion(text: string) {
  return (
    isCupQuestion(text) ||
    (projectRecipients(text).includes('cashmine-maintainer') &&
      /\b(?:aws|cloudwatch|github)\b/i.test(text))
  )
}

export function researchReply(request: SlackRequest) {
  return (
    request.intent === 'investigate' &&
    (request.agentQuestion ||
      privateFollowup(request) ||
      verificationQuestion(request.text) ||
      !!apiBrief(request.text))
  )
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

// Only the original automatic Board run can request a live delivery check.
// A saved draft or a manual rerun cannot authorize a later send.
export function draftReview(
  store: Store,
  id: string,
  version: number,
  suggestion?: string,
  checked = false,
): DomainEvent[] {
  const request = store.read('slackRequest', id)
  if (
    !request ||
    request.status !== 'pending' ||
    request.version !== version ||
    !researchReply(request)
  )
    return []
  const deciding = !!(
    checked &&
    suggestion &&
    request.agentQuestion &&
    request.deciding &&
    version === 1
  )
  return [
    {
      type: deciding ? 'slack.decided' : 'slack.review_requested',
      slackRequest: {
        ...request,
        deciding,
        suggestion,
        version: version + 1,
        updatedAt: Date.now(),
        reason: deciding
          ? 'Checking the original Slack question before replying.'
          : suggestion
            ? 'Research complete. Check the suggested reply before sending.'
            : 'Research complete. Review the reports and write a reply.',
      },
    },
  ]
}
