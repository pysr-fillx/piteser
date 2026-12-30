import timers from 'node:timers/promises'
import {
  WebClient,
  WebAPIHTTPError,
  WebAPIPlatformError,
  WebAPIRateLimitedError,
  WebAPIRequestError,
} from '@slack/web-api'
import type { ContextBlock, SectionBlock } from '@slack/types'
import type { InboundEvent } from '@piteser/core'
import { deadlineSignal } from '@piteser/core/deadlines'
import { askAgent } from './agent.ts'
import type { SlackSettings } from './config.ts'
import { apiOptions, type SlackFetch } from './installation.ts'
import type { Identity } from './router.ts'

function elapsed(ms: number) {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 1) return 'Took <1s'
  const minutes = Math.floor(seconds / 60)
  return 'Took ' + (minutes ? minutes + 'm ' : '') + (seconds % 60) + 's'
}

function formatAnswer(answer: string, ms: number) {
  // Escape Slack control sequences (including mentions) before rendering mrkdwn.
  // Bound each section without splitting a Unicode character or an escaped entity.
  const sections = ['']
  for (const char of answer) {
    const safe = char === '&' ? '&amp;' : char === '<' ? '&lt;' : char === '>' ? '&gt;' : char
    if (sections.at(-1)!.length + safe.length > 2999) {
      if (sections.length === 10) {
        sections[9] += '…'
        break
      }
      sections.push('')
    }
    sections[sections.length - 1] += safe
  }
  const footer = elapsed(ms)
  const blocks: (SectionBlock | ContextBlock)[] = sections.map((text) => ({
    type: 'section',
    text: { type: 'mrkdwn', text, verbatim: true },
  }))
  blocks.push({ type: 'context', elements: [{ type: 'plain_text', text: footer }] })
  return { text: sections.join('') + '\n\n' + footer.replace('<', '&lt;'), blocks }
}

export type OwnerInvestigation = (prompt: string, signal: AbortSignal) => Promise<string>

type Options = {
  fetchImpl: SlackFetch
  report: (message: string) => void
  agentFetch?: typeof fetch
  investigateOwner?: OwnerInvestigation | undefined
  now?: () => number
}

export function createSlackReplies(
  settings: SlackSettings,
  identity: Identity,
  {
    fetchImpl,
    report,
    agentFetch = globalThis.fetch,
    investigateOwner,
    now = () => performance.now(),
  }: Options,
) {
  const agent = settings.agent
  if (!agent) return
  const api = new WebClient(settings.botToken, apiOptions(fetchImpl))
  const shutdown = new AbortController()
  const pending = new Set<Promise<void>>()

  const reply = async (event: InboundEvent, prompt: string) => {
    const channel = event.channelId
    const threaded = event.kind === 'mention' || event.threadId !== event.messageId
    const post = () =>
      api.chat.postMessage({
        channel,
        text: 'Thinking…',
        ...(threaded && { thread_ts: event.threadId }),
        unfurl_links: false,
        unfurl_media: false,
      })
    // An ambiguous network failure could mean Slack already posted. Only retry
    // the initial post if Slack explicitly rejected it due to a rate limit.
    const sent = await post().catch(async (error: unknown) => {
      if (!(error instanceof WebAPIRateLimitedError) || error.retryAfter > 60) throw error
      await timers.setTimeout(error.retryAfter * 1000, undefined, { signal: shutdown.signal })
      return post()
    })
    if (!sent.ts || sent.channel !== channel) throw new Error('Missing Slack reply target.')
    const ts = sent.ts
    const start = now()
    const signal = AbortSignal.any([shutdown.signal, deadlineSignal(300_000)])
    let answer
    try {
      // Select exactly one provider. An investigation failure must never send
      // the private prompt or evidence to the text-only Slack endpoint.
      answer =
        event.kind === 'dm' && investigateOwner
          ? await investigateOwner(prompt, signal)
          : await askAgent(agent, prompt, signal, agentFetch)
    } catch {
      report('The Slack agent could not finish a reply.')
      answer = shutdown.signal.aborted
        ? 'Reply interrupted.'
        : 'I couldn’t finish this reply. Please try again.'
    }
    const message = formatAnswer(answer, now() - start)
    const target = { channel, ts, parse: 'none', link_names: false } as const
    const update = () => api.chat.update({ ...target, ...message })
    try {
      await update()
    } catch (error) {
      if (error instanceof WebAPIPlatformError && error.data.error === 'invalid_blocks') {
        // Keep the answer and its duration if Slack declines the rich layout.
        await api.chat.update({ ...target, text: message.text })
        return
      }
      // An edit is safe to retry against this specific placeholder.
      const delay =
        error instanceof WebAPIRateLimitedError
          ? error.retryAfter
          : error instanceof WebAPIRequestError ||
              (error instanceof WebAPIHTTPError && error.statusCode >= 500)
            ? 1
            : 0
      if (delay <= 0 || delay > 60) throw error
      await timers.setTimeout(delay * 1000, undefined, { signal: shutdown.signal })
      await update()
    }
  }

  return {
    enqueue: (event: InboundEvent) => {
      if (shutdown.signal.aborted || event.source !== 'slack' || event.senderKind === 'bot') return
      // The router authenticates incoming events. Bind the privileged callback
      // to that same installation and owner even if this queue is used directly.
      if (
        event.kind === 'dm' &&
        (event.senderKind !== 'owner' ||
          event.senderId !== identity.ownerId ||
          event.senderId === identity.botUserId ||
          !/^D[A-Z0-9]+$/.test(event.channelId) ||
          event.accountId !== identity.teamId + ':' + identity.appId ||
          settings.teamId !== identity.teamId ||
          settings.appId !== identity.appId ||
          settings.ownerId !== identity.ownerId)
      )
        return
      const tag = '<@' + identity.botUserId + '>'
      const text = event.text.trim()
      const prompt = text.startsWith(tag) ? text.slice(tag.length).trim() : text
      if (!prompt) return
      const task = reply(event, prompt)
        .catch(() =>
          report('Could not deliver a Slack reply. Check the connection and chat:write scope.'),
        )
        .finally(() => pending.delete(task))
      pending.add(task)
    },
    async stop() {
      shutdown.abort()
      await Promise.allSettled(pending)
    },
  }
}
