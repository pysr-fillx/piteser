import { slackConversation, slackOrder } from '@piteser/core/operations/routing'
import type { Agent } from '../index.ts'

// Only for synchronous, journal-derived views of the paired workspace.
// Keep one snapshot per agent, discard it on a write and independently
// verify the active channel accounts even when no write occurred.
// Session checks, tool health and in-flight model usage stay outside it.
export function atRevision<T>(build: (agent: Agent) => T) {
  type Snapshot = {
    revision: number
    scope: string
    readAt: number
    expiresAt: number
    value: T
    detach: () => void
  }
  const current = new WeakMap<Agent, Snapshot>()
  return (agent: Agent): T => {
    const { store } = agent
    const revision = store.revision
    const scope = JSON.stringify([agent.slackInbox.visibilityKey, agent.scope.commandAccounts])
    const readAt = Date.now()
    const prior = current.get(agent)
    if (
      prior &&
      prior.revision === revision &&
      prior.scope === scope &&
      prior.readAt <= readAt &&
      readAt < prior.expiresAt
    )
      return prior.value
    prior?.detach()
    current.delete(agent)
    // A draft stops being visible at expiry, even before its cleanup job runs.
    const expiry = store.db
      .prepare(`
      SELECT min(data->>'expiresAt') AS expiry FROM entities
      WHERE kind='question' AND data->>'expiresAt' > ?
    `)
      .get(readAt)?.expiry
    const value = build(agent)
    const detach = store.subscribe(() => {
      current.delete(agent)
      detach()
    })
    current.set(agent, {
      revision,
      scope,
      readAt,
      expiresAt: Number(expiry ?? Infinity),
      value,
      detach,
    })
    return value
  }
}

export const visibleCommands = atRevision((agent) => agent.scope.commands())

// A Slack ID alone is not an authorization check. Build both indexes from
// SlackInbox's admitted records. Raw payloads are read only for a detail.
export const visibleSources = atRevision((agent) => {
  const posts = agent.scope.discussions()
  const requests = agent.slackInbox.snapshot(posts).slackRequests ?? []
  const byId = new Map(requests.map((item) => [item.id, item]))
  const threads = Map.groupBy(requests, slackConversation)
  for (const stream of threads.values())
    stream.sort((a, b) => slackOrder(a.messageTs).localeCompare(slackOrder(b.messageTs)))
  return { posts, requests, byId, threads }
})
