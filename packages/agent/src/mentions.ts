import { createHash, randomUUID } from 'node:crypto'
import {
  matchesRule,
  slackChecks,
  slackMention,
  type DiscussionSummary,
  type SlackCommand,
  type SlackMention,
  type SlackMentionTransport,
  type SlackRequest,
  type SlackRule,
} from '@piteser/core'
import { AgentError, Store } from './store.ts'
import { MentionResearch, type ResearchSource } from './research.ts'
import { isSlackTask } from './slack-action.ts'
import { belongs, slackHandoffs, type Delegate } from './slack-handoffs.ts'

type Stored = SlackRequest & { ownerId: string }
type Account = Pick<SlackMentionTransport, 'teamId' | 'appId' | 'ownerId'>
type Outcome = Awaited<ReturnType<SlackMentionTransport['send']>>

function receipt(kind: string, ...parts: string[]) {
  return kind + ':' + createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function visible<T extends { ownerId: string }>({ ownerId: _owner, ...record }: T) {
  return record
}

// Public replies are independent of the private Board. Only these two exact,
// pre-authorized checks can ever leave the inbox automatically.
function triage(mention: SlackMention, rule: SlackRule | undefined, attempted: boolean) {
  if (mention.reviewOnly)
    return {
      reason: 'Shared, formatted or attached content needs review. Only the message text is shown.',
    }
  const text = mention.text.trim().toLowerCase()
  if (text !== 'ping' && text !== 'help')
    return {
      reason:
        'Only simple connection checks can be answered automatically. Review before replying.',
    }
  const check: keyof typeof slackChecks = text
  if (!rule || mention.sender === 'owner')
    return { check, reason: 'Automatic replies were off when this mention arrived.' }
  // Socket Mode can deliver an old event after a grant or re-grant. Check the
  // original post time, even for new replies in an older thread.
  if (Math.floor(Number(mention.messageTs) * 1000) <= rule.createdAt)
    return { check, reason: 'This message predates the current automatic reply rule.' }
  if (attempted) return { check, reason: 'Automatic replies are limited to one per Slack thread.' }
  return {
    check,
    reason: 'You allowed this fixed reply for this sender in this channel.',
    reply: slackChecks[check],
  }
}

export class SlackInbox {
  private readonly store: Store
  private readonly shutdown: AbortSignal
  private readonly research: MentionResearch
  private readonly delegate: Delegate
  private autoBoard = false
  private stopHandoffs?: () => Promise<void>
  private transport?: SlackMentionTransport
  private readonly sending = new Set<Promise<string>>()

  constructor(store: Store, shutdown: AbortSignal, delegate: Delegate, source?: ResearchSource) {
    this.store = store
    this.shutdown = shutdown
    this.research = new MentionResearch(store, shutdown, source)
    this.delegate = delegate
    // A previous process may have lost Slack's acknowledgement after posting.
    for (const request of store.list('slackRequest')) {
      if (request.status === 'sending') this.finish(request, 'unknown')
    }
  }

  bind(transport: SlackMentionTransport, autoBoard = false) {
    if (this.transport) throw new Error('Slack is already connected.')
    this.transport = transport
    this.autoBoard = autoBoard
    this.stopHandoffs = slackHandoffs(
      this.store,
      transport,
      this.shutdown,
      autoBoard ? this.delegate : undefined,
    )
  }

  snapshot(discussions: DiscussionSummary[]) {
    const account = this.transport
    if (!account) return {}
    const reports = new Map(this.store.list('slackResearch').map((study) => [study.id, study]))
    const labels = new Map(this.store.list('slackLabels').map((item) => [item.id, item]))
    const posts = new Set(discussions.filter((item) => item.fromSlack).map((item) => item.id))
    const queued = new Set(this.store.list('slackWork').map((item) => item.id))
    const slackRequests = this.store
      .list('slackRequest')
      .filter((item) => belongs(item, account))
      .map((item) => {
        const study = reports.get(item.id)
        const request = {
          ...visible(item),
          ...labels.get(item.id),
          ...(posts.has('brief-' + item.id) ? { delegated: true } : {}),
          ...(queued.has(item.id) ? { boardQueued: true } : {}),
        }
        if (!study) return request
        const { resolved, ...research } = study
        return {
          ...request,
          research,
          ...(resolved ? { resolved } : {}),
          updatedAt: Math.max(item.updatedAt, research.finishedAt ?? research.startedAt),
        }
      })
    const slackRules = this.store
      .list('slackRule')
      .filter((item) => belongs(item, account))
      .map((rule) => {
        const source = slackRequests.find((item) => matchesRule(item, rule))
        return {
          ...visible(rule),
          senderLabel: source?.senderLabel ?? rule.senderLabel,
          channelLabel: source?.channelLabel ?? rule.channelLabel,
        }
      })
    return {
      slackRequests,
      slackRules,
      slackReplies: !this.shutdown.aborted,
      slackResearchEnabled: this.research.enabled,
      slackAutoBoard: this.autoBoard,
    }
  }

  private ruleFor(account: Account, sender: SlackMention | SlackRequest) {
    return this.store
      .list('slackRule')
      .find((rule) => belongs(rule, account) && matchesRule(sender, rule))
  }

  async receive(input: SlackMention) {
    const account = this.transport
    if (!account || this.shutdown.aborted) return
    const mention = slackMention.parse(input)
    const { eventId, reviewOnly: _reviewOnly, researchOnly: _researchOnly, ...message } = mention
    const { teamId, appId, channelId, messageTs, threadTs, senderId, sender } = message
    if (
      teamId !== account.teamId ||
      appId !== account.appId ||
      (senderId === account.ownerId) !== (sender === 'owner')
    )
      return

    const key = receipt('mention', teamId, appId, eventId)
    const id = receipt('message', teamId, appId, channelId, messageTs)
    if (this.store.has(key) || this.store.read('slackRequest', id)) return

    // The claim receipt survives manual retries and dismissals. Even a different
    // bot replying in the same thread cannot start an automatic conversation.
    const autoKey = receipt('automatic', teamId, appId, channelId, threadTs)
    const { reply, ...decision } = triage(
      mention,
      this.ruleFor(account, mention),
      this.store.has(autoKey),
    )
    const now = Date.now()
    const slackRequest: Stored = {
      ...message,
      ...decision,
      ownerId: account.ownerId,
      id,
      version: 1,
      createdAt: now,
      updatedAt: now,
      status: 'pending',
      automatic: false,
    }
    const incoming = { type: 'slack.mention_received' as const, slackRequest }
    if (!reply) {
      const review = { type: 'slack.review_requested' as const, slackRequest }
      if (this.autoBoard && isSlackTask(mention))
        this.store.commit(key, incoming, review, {
          type: 'slack.delegation_requested',
          slackWork: { id },
        })
      else this.store.commit(key, incoming, review)
      return
    }
    this.store.commit(key, incoming)
    await this.send(account, autoKey, slackRequest, reply, true)
  }

  async dispatch(key: string, cmd: SlackCommand) {
    const account = this.transport
    if (!account || this.shutdown.aborted) throw new AgentError('Slack is unavailable.', 503)
    if (cmd.type === 'slack.revoke') {
      const rule = this.store.read('slackRule', cmd.id)
      if (!rule || !belongs(rule, account)) throw new AgentError('Rule not found.', 404)
      this.store.commit(key, { type: 'slack.rule_revoked', id: rule.id })
      return 'Automatic replies turned off.'
    }

    const request = this.store.read('slackRequest', cmd.id)
    if (!request || !belongs(request, account)) throw new AgentError('Mention not found.', 404)
    if (cmd.type === 'slack.allow') {
      if (request.sender === 'owner' || this.ruleFor(account, request))
        throw new AgentError('This rule is unavailable or already enabled.', 409)
      const { teamId, ownerId, appId, channelId, sender, senderId, senderLabel, channelLabel } =
        request
      const slackRule: SlackRule & Account = {
        id: randomUUID(),
        createdAt: Date.now(),
        teamId,
        ownerId,
        appId,
        channelId,
        sender,
        senderId,
        senderLabel,
        channelLabel,
      }
      this.store.commit(key, { type: 'slack.rule_allowed', slackRule })
      return 'Automatic replies enabled for future checks.'
    }
    if (request.version !== cmd.version)
      throw new AgentError('This mention has changed. Review it again.', 409)
    if (cmd.type === 'slack.research') return this.research.request(key, request)
    if (cmd.type === 'slack.resolve') return this.research.resolve(key, request, cmd.runId)
    if (!(
      request.status === 'pending' ||
      request.status === 'failed' ||
      (cmd.type === 'slack.dismiss' && request.status === 'unknown')
    ))
      throw new AgentError('This mention has changed. Review it again.', 409)
    if (cmd.type === 'slack.dismiss') {
      this.store.commit(key, {
        type: 'slack.dismissed',
        slackRequest: {
          ...request,
          status: 'dismissed',
          version: request.version + 1,
          updatedAt: Date.now(),
        },
      })
      return 'Mention dismissed.'
    }
    return this.send(account, key, request, cmd.text, false)
  }

  private send(
    account: SlackMentionTransport,
    key: string,
    request: Stored,
    reply: string,
    automatic: boolean,
  ) {
    const claim: Stored = {
      ...request,
      status: 'sending',
      reply,
      automatic,
      updatedAt: Date.now(),
      version: request.version + 1,
      reason: automatic ? request.reason : 'You approved this reply.',
    }
    // Serialize competing decisions before releasing control for network I/O.
    this.store.commit(key, { type: 'slack.reply_claimed', slackRequest: claim })
    const work = Promise.resolve()
      .then(() =>
        this.shutdown.aborted
          ? ('failed' as const)
          : account.send(claim.channelId, claim.threadTs, reply),
      )
      .then(
        (outcome) => this.finish(claim, outcome),
        () => this.finish(claim, 'unknown'),
      )
    this.sending.add(work)
    return work.finally(() => this.sending.delete(work))
  }

  private finish(request: Stored, status: Outcome) {
    const reason =
      status === 'sent'
        ? request.reason
        : status === 'failed'
          ? 'Slack did not accept the reply. Review it before trying again.'
          : 'Slack delivery could not be confirmed.'
    this.store.commit(null, {
      type:
        status === 'sent'
          ? 'slack.reply_sent'
          : status === 'failed'
            ? 'slack.reply_failed'
            : 'slack.delivery_unknown',
      slackRequest: {
        ...request,
        status,
        reason,
        version: request.version + 1,
        updatedAt: Date.now(),
      },
    })
    return status === 'sent' ? 'Reply sent to Slack.' : reason
  }

  close() {
    return Promise.all([
      Promise.allSettled(this.sending),
      this.research.close(),
      this.stopHandoffs?.(),
    ])
  }
}
