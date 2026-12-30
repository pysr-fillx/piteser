import type { Agent, Connectors, Models } from '@piteser/agent'
import type { SlackMentionTransport } from '@piteser/core'
import { identity, message } from '../fixture.ts'
import { makeRouter } from '../../packages/slack/src/router.ts'
import { investigations, type Investigation } from './requests.ts'

export function factory() {
  const scenarios = new Map<string, Investigation>()
  const channels = new Map<string, string>()
  const outbound: { channel: string; thread: string; text: string }[] = []
  let runtime: Agent
  let outcome: 'sent' | 'unknown' | 'failed' = 'sent'
  const slack: SlackMentionTransport = {
    ...identity,
    async lookupLabel(key) {
      return channels.get(key)
    },
    async send(channel, thread, text) {
      outbound.push({ channel, thread, text })
      return outcome
    },
  }
  const services: Connectors = {
    connections: [
      { id: 'github', available: true, description: 'Public issues and pull requests' },
      { id: 'notion', available: true, description: 'Simulated shared pages' },
      { id: 'gmail', available: false, description: 'Mail search' },
    ],
    async lookup() {
      throw new Error('Unexpected lookup')
    },
    specialists: {
      scopes: {},
      async read() {
        return 'Demo workspace. No external access.'
      },
    },
  }
  const reports = new Map([
    [
      'FillX incident review',
      'The simulated collection failed. No fresh evidence is available to attribute the errors.',
    ],
    ['Coinbase payback check', 'The sample statement has no missing dates.'],
    ['NEP2 price coverage', 'The local sample has two quotes awaiting a refresh.'],
    [
      'Weekly delivery review',
      'The sample digest arrived on time on four days. Flag the late Friday handoff for review.',
    ],
  ])
  const models: Models = {
    providers: () => [
      {
        id: 'cod',
        label: 'Codex',
        available: true,
        models: ['gpt-6.3-astra'],
        defaultModel: 'gpt-6.3-astra',
      },
    ],
    async *generate(input, _signal, usage) {
      if (input.slackDecision) {
        yield JSON.stringify({ intent: 'investigate' })
        return
      }
      if (!input.discussion) {
        yield input.prompt.includes('FillX export')
          ? 'The sample export finished at 18:20. Its last row was 20 minutes late.'
          : 'Yesterday’s checks are complete.'
        return
      }
      const { post } = JSON.parse(input.prompt) as { post: { id: string; title: string } }
      const request = runtime.store.read('slackRequest', post.id.slice('brief-'.length))
      const sample = request?.eventId && scenarios.get(request.eventId)
      if (request && !sample) throw new Error('Unknown simulated investigation')
      const outcome = sample
        ? sample.outcome
        : (reports.get(post.title) ?? 'The simulated review is complete.')
      usage?.({ input: 230, output: 40, total: 270 })
      yield sample && input.boardRole === 'coordinator'
        ? JSON.stringify({ summary: outcome, reply: outcome })
        : outcome
    },
  }
  const start = Math.floor(Date.now() / 1000) - investigations.length * 360
  const config = {
    slack,
    services,
    models,
    channels: { slack: true, telegram: true },
    autoBoard: true,
    decisions: true,
  }

  function connect(agent: Agent) {
    runtime = agent
    const route = makeRouter(
      identity,
      () => {
        throw new Error('Unexpected owner command')
      },
      () => {
        throw new Error('Unexpected channel message')
      },
      () => {
        throw new Error('Slack adapter failed')
      },
      (value) => agent.slackInbox.receive(value),
    )
    return async function deliver(
      sample: Investigation,
      part: 'opener' | 'reply',
      duplicate = false,
    ) {
      const index = investigations.indexOf(sample)
      if (index < 0) throw new Error('Unknown corpus entry')
      const channel = 'C' + sample.channel.toUpperCase().replaceAll('-', '')
      channels.set(channel, sample.channel)
      const eventId = 'Ev' + index + (part === 'reply' ? 'R' : 'O')
      scenarios.set(eventId, sample)
      const base = start + index * 360
      const root = base + '.000014'
      const ts = part === 'reply' ? base + 120 + '.000016' : root
      const envelope = message(
        {
          type: 'app_mention',
          channel_type: 'channel',
          user: 'U' + sample.author.toUpperCase(),
          user_profile: { display_name: sample.author, team: identity.teamId },
          channel,
          ts,
          ...(part === 'reply' ? { thread_ts: root } : {}),
          text: '<@UBOT> ' + sample[part],
        },
        { event_id: eventId, event_time: Math.floor(Number(ts)) },
      )
      if (duplicate) return route(envelope)
      const finish = Promise.withResolvers<string>()
      let id: string | undefined
      const detach = agent.store.subscribe((event) => {
        if (
          event.type === 'slack.mention_received' &&
          agent.store.read('slackRequest', event.id)?.eventId === eventId
        )
          id = event.id
        if (!id || (event.id !== id && event.id !== 'brief-' + id)) return
        if (
          event.type === 'slack.review_requested' &&
          agent.store.read('discussion', 'brief-' + id)
        )
          return
        if (
          [
            'discussion.completed',
            'discussion.cancelled',
            'discussion.failed',
            'slack.delegation_skipped',
            'slack.review_requested',
          ].includes(event.type)
        )
          finish.resolve(event.type)
      })
      try {
        const admitted = await route(envelope)
        if (admitted !== 'received' || !id)
          throw new Error('Not admitted: ' + sample.key + ' (' + admitted + ')')
        const result = await finish.promise
        if (result !== 'discussion.completed')
          throw new Error(sample.key + ' ' + part + ': ' + result)
        return id
      } finally {
        detach()
      }
    }
  }
  return {
    config,
    connect,
    outbound,
    delivery(next: typeof outcome) {
      outcome = next
    },
  }
}
