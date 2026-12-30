import {
  specialistProject,
  type SlackIntent,
  type SlackMention,
  type SlackRequest,
} from '@piteser/core'
import { asksForSilence, researchReply } from './slack-draft.ts'
import type { Models } from './index.ts'
import type { SlackClassifications } from './slack-classifications.ts'
import { classifySlack, privateFollowup } from './slack-decision.ts'
import type { Notice, Store } from './store.ts'

type Stored = SlackRequest & { ownerId: string }
type Waiting = {
  grant: string | undefined
  agentGrant: string | undefined
  runId?: string
}
type Answer = (request: Stored, suggestion: string, grant: string | undefined) => void

// Workspace templates never interpolate a Slack profile, model response,
// project path or private finding. Research has a separate opt-in.
function capability(teamAvailable: boolean) {
  return teamAvailable
    ? 'I can coordinate private research and summarize it for my owner.'
    : 'I can collect requests for my owner. My research team is unavailable right now.'
}

function readiness(cashmine: boolean) {
  return [
    cashmine
      ? '1. I coordinate research with CashMine Engineer and CashMine Maintainer. My owner must confirm backend ownership.'
      : '1. I coordinate private research. My owner must confirm any project role.',
    '2. I can review the agreements in this message. I cannot accept them for my owner.',
    '3. I can investigate and propose changes. I need approval to patch, publish or deploy.',
    '4. I receive mentions from people and agents. This workflow does not open pins or follow links.',
    '5. Team rules cannot override owner approval or repository requirements. I cannot grant access or share credentials.',
    'NEED: role confirmation from my owner.',
  ].join('\n')
}

const reasons: Record<SlackIntent, string> = {
  connection: 'Connection check.',
  capabilities: 'Question about current capabilities.',
  investigate: 'Investigating privately.',
  readiness: 'Waiting for the team to finish its readiness review.',
  implement: 'Private planning only. Changes need your approval.',
  review: 'No safe automatic decision. Review this request.',
  ignore: 'No action needed. You can dismiss this mention.',
}

// Classify one mention at a time, independently of Slack delivery and Board
// turns. Only work accepted during this process can produce a public answer.
export class SlackRouting {
  private readonly store: Store
  private readonly classifications: SlackClassifications
  private readonly models: Models
  private readonly shutdown: AbortSignal
  private readonly answer: Answer
  private readonly deliverResearch: (request: Stored, grant: string) => void
  private readonly waiting = new Map<string, Waiting>()
  private readonly detach: () => void
  private tail = Promise.resolve()

  constructor(
    store: Store,
    classifications: SlackClassifications,
    models: Models,
    shutdown: AbortSignal,
    answer: Answer,
    deliverResearch: (request: Stored, grant: string) => void,
  ) {
    this.store = store
    this.classifications = classifications
    this.models = models
    this.shutdown = shutdown
    this.answer = answer
    this.deliverResearch = deliverResearch
    this.detach = store.subscribe((notice) => this.observe(notice))
  }

  enqueue(mention: SlackMention, id: string, grant: string | undefined, agentGrant?: string) {
    this.tail = this.tail
      .then(async () => {
        if (!this.pending(id) || this.store.read('slackClassification', id)) return
        const coordinator = this.store.read('bot', 'piteser')
        const intent = coordinator
          ? await classifySlack(this.models, coordinator, mention, this.shutdown, (runId, call) =>
              this.classifications.record(id, runId, call),
            )
          : 'review'
        const current = this.pending(id)
        if (!current) return
        const slackRequest = {
          ...current,
          deciding: intent === 'readiness' || intent === 'investigate',
          intent,
          ...(intent === 'investigate' && agentGrant ? { agentQuestion: true as const } : {}),
          updatedAt: Date.now(),
          reason: reasons[intent],
        }
        if (intent === 'connection' || intent === 'capabilities') {
          const providers = this.models.providers()
          const team = this.store
            .list('bot')
            .some(
              (bot) =>
                !bot.coordinator &&
                (bot.id === 'planner' || bot.id === 'reviewer' || specialistProject(bot.id)) &&
                providers.some(
                  (p) => p.available && p.id === bot.provider && p.models.includes(bot.model),
                ),
            )
          const status =
            intent === 'connection'
              ? 'Here. I receive Slack mentions from people and agents. DONE'
              : capability(team) + ' Patches, publishing and deployment need approval. DONE'
          this.answer(slackRequest, status, grant)
          return
        }
        if (intent === 'ignore' && privateFollowup(mention)) {
          // File updates quietly. Only the owner can dismiss an item, so a
          // mistaken classification cannot block manual research or a reply.
          this.store.commit(null, {
            type: 'slack.decided',
            slackRequest: {
              ...slackRequest,
              reason: 'Filed as an update. You can still act on it.',
            },
          })
          return
        }
        if (intent === 'review' || intent === 'ignore') {
          this.store.commit(null, { type: 'slack.review_requested', slackRequest })
          return
        }
        // The Board must claim this specific queue entry before an acknowledgment.
        if (intent !== 'implement') this.waiting.set(id, { grant, agentGrant })
        this.store.commit(
          null,
          {
            type: intent === 'implement' ? 'slack.review_requested' : 'slack.decided',
            slackRequest,
          },
          { type: 'slack.delegation_requested', slackWork: { id } },
        )
      })
      .catch(() => {
        this.waiting.delete(id)
        this.classifications.review(
          id,
          1,
          'Automatic review failed. Check the request before replying.',
        )
      })
  }

  private pending(id: string) {
    if (this.shutdown.aborted) return
    const request = this.store.read('slackRequest', id)
    if (request?.status === 'pending' && request.version === 1) return request
  }

  private observe({ type, id }: Notice) {
    if (!this.waiting.size || this.shutdown.aborted) return
    if (type === 'slack.dismissed' || type === 'slack.reply_claimed') {
      this.waiting.delete(id)
      return
    }
    const done = type === 'discussion.completed'
    if (
      !done &&
      type !== 'discussion.failed' &&
      type !== 'discussion.cancelled' &&
      type !== 'slack.delegated' &&
      type !== 'slack.delegation_skipped'
    )
      return
    const fromBoard = type.startsWith('discussion.')
    if (fromBoard && !id.startsWith('brief-')) return
    const key = fromBoard ? id.slice('brief-'.length) : id
    const waiting = this.waiting.get(key)
    if (!waiting) return
    // Observe the entire committed batch before publishing another event.
    const post = this.store.read('discussion', 'brief-' + key)
    const run = post?.fromSlack ? post.run : undefined
    const item = this.pending(key)
    if (
      type === 'slack.delegated' &&
      run &&
      item &&
      (item.intent === 'readiness' || (researchReply(item) && !asksForSilence(item.text)))
    ) {
      waiting.runId = run.id
      return
    }
    this.waiting.delete(key)
    queueMicrotask(() => {
      if (this.shutdown.aborted) return
      if (waiting.agentGrant && done && run?.status === 'completed' && waiting.runId === run.id) {
        const candidate = this.store.read('slackRequest', key)
        if (
          candidate?.agentQuestion &&
          candidate.deciding &&
          candidate.status === 'pending' &&
          candidate.version === 2 &&
          candidate.suggestion
        ) {
          this.deliverResearch(candidate, waiting.agentGrant)
          return
        }
      }
      const current = this.pending(key)
      if (!current) return
      if (run && type === 'slack.delegated' && current.intent === 'investigate') {
        this.answer(
          current,
          'I’ve started a private investigation. Any changes need approval.',
          waiting.grant,
        )
      } else if (
        current.intent === 'readiness' &&
        run &&
        done &&
        waiting.runId === run.id &&
        run.status === 'completed'
      ) {
        const team = run.delegation?.specialists.map((bot) => bot.id)
        this.answer(
          { ...current, readinessRunId: run.id },
          readiness(!!team?.includes('cashmine-engineer') && team.includes('cashmine-maintainer')),
          waiting.grant,
        )
      } else {
        this.classifications.review(
          key,
          1,
          'The team could not finish this request. No automatic reply was sent.',
        )
      }
    })
  }

  async close() {
    this.detach()
    this.waiting.clear()
    await this.tail
  }
}
