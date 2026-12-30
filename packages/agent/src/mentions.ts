import { createHash, randomUUID } from 'node:crypto'
import {
  matchesRule,
  needsSlackCheck,
  slackChecks,
  slackMention,
  stripSlackStatusMarkup,
  type DiscussionSummary,
  type ProjectKey,
  type SlackCommand,
  type SlackMention,
  type SlackMentionTransport,
  type SlackRequest,
  type SlackRule,
  type Workspace,
} from '@piteser/core'
import { AgentError, Store, type DomainEvent } from './store.ts'
import { MentionResearch, type ResearchSource } from './research.ts'
import { canClassifySlack, privateFollowup } from './slack-decision.ts'
import { assignSlackProject, coordinateSlack } from './slack-context.ts'
import { asksForSilence, verificationQuestion } from './slack-draft.ts'
import { agentQuestion } from './agent-answer.ts'
import { SlackRouting } from './slack-routing.ts'
import { SlackClassifications } from './slack-classifications.ts'
import type { Models } from './index.ts'
import { isSlackTask } from './slack-action.ts'
import { belongs, slackHandoffs, type Delegate } from './slack-handoffs.ts'

type Stored = SlackRequest & {
  ownerId: string
  eventId?: string | undefined
  originalText?: string | undefined
}
type SlackView = Pick<
  Workspace,
  | 'slackRequests'
  | 'slackRules'
  | 'slackReplies'
  | 'slackResearchEnabled'
  | 'slackAutoBoard'
  | 'slackDecisions'
  | 'slackWorkspaceReplies'
  | 'slackAgentReplies'
  | 'slackWorkspaceVersion'
>
type Account = Pick<SlackMentionTransport, 'teamId' | 'appId' | 'ownerId'>
type Outcome = Awaited<ReturnType<SlackMentionTransport['send']>>

export function receipt(kind: string, ...parts: string[]) {
  return kind + ':' + createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function visible<T extends { ownerId: string }>({ ownerId: _owner, ...record }: T) {
  return record
}

// Existing per-sender grants only cover the two literal, unformatted checks.
function triage(
  mention: SlackMention,
  rule: SlackRule | undefined,
  attempted: boolean,
  workspace: boolean,
) {
  if (privateFollowup(mention))
    return { reason: 'Collected privately. Review this request before replying.' }
  if (mention.reviewOnly)
    return {
      reason: 'Shared, formatted or attached content needs review. Only the message text is shown.',
    }
  const text = mention.text.trim().toLowerCase()
  if (text !== 'ping' && text !== 'help')
    return {
      reason: 'Review this mention before replying.',
    }
  const check: keyof typeof slackChecks = text
  if (!workspace && (!rule || mention.sender === 'owner'))
    return { check, reason: 'Automatic replies were off when this mention arrived.' }
  // Socket Mode can deliver an old event after a grant or re-grant. Check the
  // original post time, even for new replies in an older thread.
  if (!workspace && rule && Math.floor(Number(mention.messageTs) * 1000) <= rule.createdAt)
    return { check, reason: 'This message predates the current automatic reply rule.' }
  if (attempted) return { check, reason: 'Automatic replies are limited to one per Slack thread.' }
  return {
    check,
    reason: workspace
      ? 'You enabled automatic workspace replies.'
      : 'You allowed this fixed reply for this sender in this channel.',
    reply:
      workspace && check === 'help'
        ? 'Mention me to check my capabilities or request private research. My owner approves changes.'
        : slackChecks[check],
  }
}

export class SlackInbox {
  private readonly store: Store
  private readonly shutdown: AbortSignal
  private readonly research: MentionResearch
  private readonly classifications: SlackClassifications
  private readonly onAccountBound: () => void
  private readonly delegate: Delegate
  private readonly privateChecks: boolean
  private autoBoard = false
  private readonly models: Models | undefined
  private routing?: SlackRouting
  private stopHandoffs?: () => Promise<void>
  private transport?: SlackMentionTransport
  private readonly sending = new Set<Promise<string>>()

  constructor(
    store: Store,
    shutdown: AbortSignal,
    delegate: Delegate,
    source?: ResearchSource,
    models?: Models,
    privateChecks = false,
    onAccountBound: () => void = () => {},
  ) {
    this.onAccountBound = onAccountBound
    this.privateChecks = privateChecks
    this.models = models
    this.store = store
    this.shutdown = shutdown
    this.research = new MentionResearch(store, shutdown, source)
    this.delegate = delegate
    this.classifications = new SlackClassifications(store)
    // A previous process may have lost Slack's acknowledgement after posting.
    for (const request of store.list('slackRequest')) {
      if (request.status === 'sending') this.finish(request, 'unknown')
    }
  }

  // A transport can be bound or rotate to another owner without a journal
  // write. A previously authorized projection must not cross that boundary.
  get visibilityKey() {
    const account = this.transport
    return account && JSON.stringify([account.teamId, account.appId, account.ownerId])
  }

  // Edited briefs have the same stable ID as automatic handoffs, even
  // when their Board post predates the fromSlack flag. Never join by title.
  hiddenBriefs(): ReadonlySet<string> {
    const account = this.transport
    const rows = this.store.db
      .prepare(`
      SELECT id FROM entities WHERE kind='slackRequest' AND (
        data->>'teamId' IS NOT ? OR data->>'appId' IS NOT ? OR data->>'ownerId' IS NOT ?
      )
    `)
      .iterate(account?.teamId ?? null, account?.appId ?? null, account?.ownerId ?? null)
    const hidden = new Set<string>()
    for (const row of rows) hidden.add('brief-' + row.id)
    return hidden
  }

  bind(transport: SlackMentionTransport, autoBoard = false, decisions = autoBoard) {
    if (this.transport) throw new Error('Slack is already connected.')
    this.transport = transport
    this.autoBoard = autoBoard
    // A restart must not create a new opportunity to send an old answer.
    for (const request of this.store.list('slackRequest')) {
      if (belongs(request, transport) && request.deciding && request.status === 'pending')
        this.classifications.review(
          request.id,
          request.version,
          'Automatic review was interrupted. No reply sent.',
        )
    }
    if (autoBoard && decisions && this.models)
      this.routing = new SlackRouting(
        this.store,
        this.classifications,
        this.models,
        this.shutdown,
        (request, suggestion, grant) => this.answer(transport, request, suggestion, grant),
        (request, grant) => {
          const work = this.deliverResearch(transport, request, grant).catch(() => {
            console.error('Could not complete automatic Slack delivery.')
            return ''
          })
          this.sending.add(work)
          void work.finally(() => this.sending.delete(work))
        },
      )
    this.stopHandoffs = slackHandoffs(
      this.store,
      transport,
      this.shutdown,
      autoBoard ? this.delegate : undefined,
    )
    this.onAccountBound()
  }

  snapshot(discussions: DiscussionSummary[]): SlackView {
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
        // Raw source metadata is fetched only for an authorized Intake detail.
        const { eventId: _eventId, originalText: _originalText, ...display } = item
        const request = {
          ...visible(display),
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
      slackDecisions: !!this.routing,
      slackWorkspaceReplies: !!this.workspace(account),
      ...(account.confirmDirect
        ? { slackAgentReplies: !!this.workspace(account)?.agentSince }
        : {}),
      ...(this.routing ? { slackWorkspaceVersion: this.workspaceVersion(account) } : {}),
    }
  }

  private workspaceVersion(account: Account) {
    const id = receipt('workspace', account.teamId, account.appId, account.ownerId)
    return this.store.read('slackWorkspace', id)?.grant ?? id
  }

  private workspace(account: Account) {
    if (!this.routing) return
    const id = receipt('workspace', account.teamId, account.appId, account.ownerId)
    const rule = this.store.read('slackWorkspace', id)
    return rule?.enabled && belongs(rule, account) ? rule : undefined
  }

  private agentGrant(account: SlackMentionTransport, message: SlackMention | SlackRequest) {
    const rule = this.workspace(account)
    if (
      !rule?.agentSince ||
      !account.confirmDirect ||
      !agentQuestion(message) ||
      Math.floor(Number(message.messageTs) * 1000) <= rule.agentSince
    )
      return
    return rule.grant
  }

  private async deliverResearch(account: SlackMentionTransport, candidate: Stored, grant: string) {
    let confirmed = false
    if (account.confirmDirect && this.agentGrant(account, candidate) === grant) {
      try {
        confirmed = await account.confirmDirect(candidate)
      } catch {
        // A missing channel, stale message or unavailable API requires review.
      }
    }
    // Sending, dismissal, a grant rotation or a newer draft can win during
    // the Slack read. Claim only this version, immediately before delivery.
    const request = this.store.read('slackRequest', candidate.id)
    if (
      this.shutdown.aborted ||
      !request ||
      request.status !== 'pending' ||
      request.version !== candidate.version ||
      !request.deciding ||
      !belongs(request, account)
    )
      return ''
    const { teamId, appId, channelId, threadTs, suggestion } = request
    const key = receipt('agent-answer', teamId, appId, channelId, request.messageTs)
    // Multiple distinct questions are legitimate. Bound bot-to-bot loops,
    // counting failed and uncertain attempts too.
    const recent = this.store
      .list('slackRequest')
      .filter(
        (item) =>
          belongs(item, account) &&
          item.channelId === channelId &&
          item.threadTs === threadTs &&
          item.automatic &&
          item.agentQuestion &&
          item.reply &&
          item.updatedAt > Date.now() - 3600000,
      )
    const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
    const repeated =
      recent.length >= 5 ||
      recent.some(
        (item) => normalize(item.text) === normalize(request.text) || item.reply === suggestion,
      )
    if (
      confirmed &&
      !repeated &&
      !this.store.has(key) &&
      request.agentQuestion &&
      suggestion &&
      this.agentGrant(account, request) === grant
    ) {
      return this.send(
        account,
        key,
        { ...request, reason: 'Direct research replies for internal agents are enabled.' },
        suggestion,
        true,
      )
    }
    this.store.commit(null, {
      type: 'slack.review_requested',
      slackRequest: {
        ...request,
        deciding: false,
        updatedAt: Date.now(),
        reason: repeated
          ? 'Repeated question or thread limit reached. Review before replying.'
          : 'Could not confirm the current message and permission. Review before replying.',
      },
    })
    return ''
  }

  private answer(
    account: SlackMentionTransport,
    request: Stored,
    suggestion: string,
    grant: string | undefined,
  ) {
    const { teamId, appId, channelId, threadTs } = request
    const key = receipt('automatic', teamId, appId, channelId, threadTs)
    const attempted = this.store.has(key)
    const silent = asksForSilence(request.text)
    if (
      !privateFollowup(request) &&
      grant &&
      this.workspace(account)?.grant === grant &&
      !attempted &&
      !silent &&
      !this.shutdown.aborted
    ) {
      const reason = 'You enabled automatic workspace replies.'
      void this.send(account, key, { ...request, reason }, suggestion, true)
      return
    }
    const reason = silent
      ? 'The sender asked for no reply.'
      : attempted
        ? 'Automatic replies are limited to one per Slack thread.'
        : 'Review this suggested reply before sending.'
    this.store.commit(null, {
      type: 'slack.review_requested',
      slackRequest: {
        ...request,
        reason,
        suggestion: silent ? undefined : suggestion,
        deciding: false,
        updatedAt: Date.now(),
      },
    })
  }

  // Paired manual briefs share the native receipt ID. Only the current
  // installation can change the project of an unassigned request.
  assignProject(post: string, project: ProjectKey): DomainEvent[] {
    if (!this.transport || !post.startsWith('brief-')) return []
    const request = this.store.read('slackRequest', post.slice('brief-'.length))
    if (!request || !belongs(request, this.transport)) return []
    return assignSlackProject(this.store, request, project)
  }

  private ruleFor(account: Account, sender: SlackMention | SlackRequest) {
    return this.store
      .list('slackRule')
      .find((rule) => belongs(rule, account) && matchesRule(sender, rule))
  }

  async receive(input: SlackMention) {
    const account = this.transport
    if (!account || this.shutdown.aborted) return
    const { originalText, ...mention } = slackMention.parse(input)
    const {
      eventId,
      reviewOnly: _review,
      researchOnly: _research,
      historyContext: _historyContext,
      followupContext: _legacy,
      ...message
    } = mention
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

    // Only the current native message can authorize a template or answer.
    const followup = privateFollowup(mention)

    // Templates have a separate, once-per-thread receipt. The optional
    // research grant is limited to individual live bot questions.
    const autoKey = receipt('automatic', teamId, appId, channelId, threadTs)
    // Inline source references may be researched but never trigger a template.
    const inline = mention.researchOnly && stripSlackStatusMarkup(mention.text).includes('`')
    // Private verification must never inherit a workspace acknowledgment or a
    // direct bot answer grant. Normal screening and classification still apply.
    const privateChecks = this.privateChecks && verificationQuestion(mention.text)
    const policy = privateChecks ? undefined : this.workspace(account)
    const ownerOnly =
      !!policy?.agentSince && sender === 'bot' && !followup && !agentQuestion(mention)
    const workspace = followup || inline || ownerOnly ? undefined : policy
    const grant =
      workspace && Math.floor(Number(messageTs) * 1000) > workspace.changedAt
        ? workspace.grant
        : undefined
    const { reply, ...decision } = triage(
      mention,
      followup || privateChecks || ownerOnly ? undefined : this.ruleFor(account, mention),
      this.store.has(autoKey),
      !!grant,
    )
    const now = Date.now()
    const slackRequest: Stored = {
      ...message,
      ...decision,
      eventId,
      ...(originalText !== undefined ? { originalText } : {}),
      ownerId: account.ownerId,
      id,
      version: 1,
      createdAt: now,
      updatedAt: now,
      status: 'pending',
      automatic: false,
    }
    const classify =
      !!this.routing &&
      !decision.check &&
      !ownerOnly &&
      canClassifySlack({ ...mention, followupContext: undefined })
    const { routing, earlier, corrections } = coordinateSlack(
      this.store,
      slackRequest,
      mention,
      classify,
    )
    slackRequest.routing = routing
    if (earlier) slackRequest.followupContext = earlier
    if (routing.decision === 'hold')
      slackRequest.reason = 'Review the thread scope before assigning this request.'
    const incoming = { type: 'slack.mention_received' as const, slackRequest }
    if (!reply) {
      if (this.routing && classify && routing.decision !== 'hold') {
        slackRequest.deciding = true
        slackRequest.reason = 'Checking the request privately.'
        this.store.commit(key, incoming, ...corrections, {
          type: 'slack.decision_requested',
          slackRequest,
        })
        this.routing.enqueue(
          {
            ...message,
            eventId,
            reviewOnly: mention.reviewOnly,
            researchOnly: mention.researchOnly,
            followupContext: earlier,
          },
          id,
          earlier ? undefined : grant,
          privateChecks || earlier ? undefined : this.agentGrant(account, mention),
        )
        return
      }
      const review = { type: 'slack.review_requested' as const, slackRequest }
      if (this.autoBoard && !this.routing && !followup && isSlackTask(mention))
        this.store.commit(key, incoming, ...corrections, review, {
          type: 'slack.delegation_requested',
          slackWork: { id },
        })
      else this.store.commit(key, incoming, ...corrections, review)
      return
    }
    this.store.commit(key, incoming, ...corrections)
    await this.send(account, autoKey, slackRequest, reply, true)
  }

  async dispatch(
    key: string,
    cmd: Exclude<SlackCommand, { type: 'slack.monitor' | 'slack.recover' }>,
  ) {
    const account = this.transport
    if (!account || this.shutdown.aborted) throw new AgentError('Slack is unavailable.', 503)
    if (cmd.type === 'slack.agentReplies') {
      const rule = this.workspace(account)
      if (
        !rule ||
        rule.grant !== cmd.expected ||
        !!rule.agentSince === cmd.enabled ||
        (cmd.enabled && !account.confirmDirect)
      )
        throw new AgentError(
          'Check workspace replies and refresh before changing agent replies.',
          409,
        )
      this.store.commit(key, {
        type: 'slack.workspace_changed',
        slackWorkspace: {
          ...rule,
          grant: randomUUID(),
          agentSince: cmd.enabled ? Date.now() : undefined,
        },
      })
      return cmd.enabled
        ? 'Direct replies enabled for new internal bot questions.'
        : 'Direct agent replies turned off.'
    }
    if (cmd.type === 'slack.workspace') {
      if (!this.routing) throw new AgentError('Slack decisions are unavailable.', 409)
      const { teamId, appId, ownerId } = account
      const id = receipt('workspace', teamId, appId, ownerId)
      if (
        this.workspaceVersion(account) !== cmd.expected ||
        Boolean(this.workspace(account)) === cmd.enabled
      )
        throw new AgentError('Workspace replies have already changed.', 409)
      this.store.commit(key, {
        type: 'slack.workspace_changed',
        slackWorkspace: {
          id,
          teamId,
          appId,
          ownerId,
          enabled: cmd.enabled,
          changedAt: Date.now(),
          grant: randomUUID(),
        },
      })
      return cmd.enabled
        ? 'Workspace replies enabled for new mentions.'
        : 'Workspace replies turned off.'
    }
    if (cmd.type === 'slack.revoke') {
      const rule = this.store.read('slackRule', cmd.id)
      if (!rule || !belongs(rule, account)) throw new AgentError('Rule not found.', 404)
      this.store.commit(key, { type: 'slack.rule_revoked', id: rule.id })
      return this.workspace(account)
        ? 'Sender rule removed. Workspace replies are still on.'
        : 'Automatic replies turned off.'
    }

    const request = this.store.read('slackRequest', cmd.id)
    if (!request || !belongs(request, account)) throw new AgentError('Mention not found.', 404)
    if (cmd.type === 'slack.allow') {
      if (privateFollowup(request) || request.sender === 'owner' || this.ruleFor(account, request))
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
    if (cmd.type === 'slack.assess') {
      if (
        !needsSlackCheck(request) ||
        cmd.text !== request.reply ||
        cmd.replyVersion !== request.replyVersion
      )
        throw new AgentError('This delivery check changed. Review the current reply.', 409)
      const at = Date.now()
      // Keep the provider's unknown outcome, its reason and the exact claimed
      // reply. Never reuse a send claim or resolve Board or repository work.
      this.store.commit(key, {
        type: 'slack.delivery_assessed',
        slackRequest: {
          ...request,
          assessment: { observation: cmd.observation, at, version: request.version },
          version: request.version + 1,
          updatedAt: at,
        },
      })
      return 'Your Slack check was recorded. Nothing was sent.'
    }
    if (cmd.type === 'slack.research') return this.research.request(key, request)
    if (cmd.type === 'slack.resolve') return this.research.resolve(key, request, cmd.runId)
    if (request.status !== 'pending' && request.status !== 'failed')
      throw new AgentError('This mention has changed. Review it again.', 409)
    if (cmd.type === 'slack.dismiss') {
      this.store.commit(key, {
        type: 'slack.dismissed',
        slackRequest: {
          ...request,
          status: 'dismissed',
          deciding: false,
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
      deciding: false,
      reply,
      replyVersion: request.version,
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
      this.routing?.close(),
    ]).finally(() => this.classifications.close())
  }
}
