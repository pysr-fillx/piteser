import { isDeepStrictEqual } from 'node:util'
import { slackUserTag, type SlackMentionTransport, type SlackRequest } from '@piteser/core'
import { AgentError, type Store } from './store.ts'

type Account = Pick<SlackMentionTransport, 'teamId' | 'appId' | 'ownerId'>
export function belongs(item: Account, account: Account) {
  return (
    item.teamId === account.teamId &&
    item.appId === account.appId &&
    item.ownerId === account.ownerId
  )
}

// A directory lookup can finish after an approval, dismissal or send. Names
// have a separate projection and never change the version used for consent.
async function resolveLabels(
  store: Store,
  account: SlackMentionTransport,
  request: SlackRequest,
  shutdown: AbortSignal,
) {
  const lookup = account.lookupLabel
  if (!lookup || shutdown.aborted) return
  const { id, senderId, channelId, text } = request
  const users = new Set<string>()
  for (const tag of text.matchAll(slackUserTag)) {
    users.add(tag[1]!)
    if (users.size >= 16) break
  }
  const previous = store.read('slackLabels', id)
  const ids = new Set(users)
  if (!request.senderLabel) ids.add(senderId)
  if (!request.channelLabel) ids.add(channelId)
  const entries = await Promise.all(
    Array.from(ids, async (key) => [key, await lookup(key).catch(() => undefined)] as const),
  )
  if (shutdown.aborted) return
  const labels = new Map(entries)
  const senderLabel = labels.get(senderId) ?? previous?.senderLabel
  const channelLabel = labels.get(channelId) ?? previous?.channelLabel
  const userLabels = { ...previous?.userLabels }
  for (const key of users) {
    const name = labels.get(key)
    if (name) userLabels[key] = name
  }
  if (!senderLabel && !channelLabel && !Object.keys(userLabels).length) return
  const slackLabels = {
    id,
    userLabels,
    ...(senderLabel ? { senderLabel } : {}),
    ...(channelLabel ? { channelLabel } : {}),
  }
  if (!isDeepStrictEqual(previous, slackLabels))
    store.commit(null, { type: 'slack.labels_resolved', slackLabels })
}

export type Delegate = (request: SlackRequest) => void

// The inbox writes the queue entry with the original receipt. Only a committed,
// explicitly eligible mention can wake the Board. No historical text is reclassified.
export function slackHandoffs(
  store: Store,
  account: SlackMentionTransport,
  shutdown: AbortSignal,
  delegate: Delegate | undefined,
) {
  const jobs = new Map<string, Promise<void>>()
  function label(request: SlackRequest) {
    const work = resolveLabels(store, account, request, shutdown)
      .catch(() => console.error('Could not save Slack display names.'))
      .finally(() => jobs.delete(request.id))
    jobs.set(request.id, work)
    return work
  }

  let scheduled = false
  let pending = false
  function schedule() {
    if (scheduled || !pending || shutdown.aborted) return
    scheduled = true
    // Release the previous run's slot before checking capacity.
    setImmediate(() => {
      scheduled = false
      if (shutdown.aborted || !store.db.isOpen) return
      for (const { id } of store.list('slackWork').reverse()) {
        const request = store.read('slackRequest', id)
        if (!request || !belongs(request, account)) continue
        if (delegate && request.status !== 'dismissed') {
          const lookup = jobs.get(id)
          if (lookup) {
            void lookup.then(schedule)
            return
          }
          try {
            delegate({ ...request, ...store.read('slackLabels', id) })
            return
          } catch (error) {
            if (error instanceof AgentError && error.status === 429) return
            if (!(error instanceof AgentError)) console.error('Could not start Slack delegation.')
          }
        }
        // No automatic retries for a changed team or an unavailable provider.
        // The original mention is still available for a manual handoff.
        store.commit(null, { type: 'slack.delegation_skipped', id })
      }
      pending = false
    })
  }
  const detach = store.subscribe(({ type, id }) => {
    if (type === 'slack.mention_received' && account.lookupLabel) {
      const request = store.read('slackRequest', id)!
      if (belongs(request, account)) void label(request)
    }
    if (type === 'slack.delegation_requested') pending = true
    if (
      type === 'slack.delegation_requested' ||
      type === 'slack.dismissed' ||
      /^(discussion|task|run)\.(completed|reported|failed|cancelled)$/.test(type)
    )
      schedule()
  })
  const saved = store.list('slackRequest').filter((item) => belongs(item, account))
  const queued = new Set(store.list('slackWork').map((item) => item.id))
  pending = queued.size > 0
  for (const request of saved) if (queued.has(request.id)) void label(request)
  schedule()
  // Refresh previously saved mentions gently, without fetching channel history.
  const refresh = (async () => {
    for (const request of saved) {
      if (shutdown.aborted || !account.lookupLabel) return
      if (!queued.has(request.id)) await label(request)
    }
  })()
  return async () => {
    detach()
    await Promise.allSettled([refresh, ...jobs.values()])
  }
}
