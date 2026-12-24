// Only accept the owner of a single workspace installation. Never pass raw
// Slack bodies, SDK clients, tokens or reply destinations into the handler's output.
export function normalize(body, identity) {
  const { teamId, ownerId, appId, botUserId, appVerified } = identity
  if (!teamId || !ownerId || !appId || !botUserId ||
      body?.type !== 'event_callback' || !body.event_id ||
      body.team_id !== teamId || body.api_app_id !== appId) return
  const e = body.event
  if (!e || e.user !== ownerId || e.user === botUserId || e.subtype ||
      e.bot_id || e.bot_profile || e.hidden || !e.channel || !e.ts ||
      typeof e.text !== 'string') return
  // auth.test doesn't always include app_id. Check the installed bot identity
  // from the envelope when needed. The authorization is not the human sender.
  const bots = Array.isArray(body.authorizations)
    ? body.authorizations.filter(a => a?.is_bot === true) : []
  const matches = bots.some(a => a.user_id === botUserId && (!a.team_id || a.team_id === teamId))
  if (!matches && (!appVerified || bots.length > 0)) return

  let text = e.text.trim()
  const dm = e.type === 'message' && e.channel_type === 'im'
  const mention = '<@' + botUserId + '>'
  if (!dm) {
    if (e.type !== 'app_mention' || !text.startsWith(mention)) return
    text = text.slice(mention.length).trim()
  }
  if (!text) return
  return Object.freeze({
    id: body.event_id, teamId, appId, userId: e.user,
    kind: dm ? 'dm' : 'mention', channelId: e.channel,
    threadTs: e.thread_ts || e.ts, text
  })
}

export function makeRouter(identity, handler, send, report = console.error) {
  const active = new Set()
  const recent = new Map()
  return async body => {
    const message = normalize(body, identity)
    if (!message) return 'ignored'
    const { id, channelId, threadTs } = message
    if (active.has(id) || recent.has(id)) return 'duplicate'
    active.add(id)
    let status = 'ignored'
    try {
      const text = await handler(message)
      if (text == null) return status
      if (typeof text !== 'string' || !text.trim()) throw new Error('Expected non-empty text')
      await send({
        channel: channelId, thread_ts: threadTs, text, mrkdwn: false,
        unfurl_links: false, unfurl_media: false
      })
      status = 'sent'
    } catch {
      // An ambiguous timeout may mean Slack accepted the message.
      // Avoid reposting it automatically. A fresh command has a new event ID.
      status = 'failed'
      report('Could not confirm a reply. Check Slack before sending a new command.')
    } finally {
      active.delete(id)
      recent.set(id, status)
      if (recent.size > 1000) recent.delete(recent.keys().next().value)
    }
    return status
  }
}
