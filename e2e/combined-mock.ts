// Preloaded only in the isolated CLI child. The demo's Slack fetch is also
// completely local and refuses unknown requests.
import '../demo/mock-slack.ts'

const slack = globalThis.fetch
const telegram = 'https://api.telegram.org/bot' + process.env.TELEGRAM_BOT_TOKEN + '/'
const ok = (result: unknown) => Response.json({ ok: true, result })
let delivered = false

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.href === 'https://slack.com/api/chat.postMessage' && typeof init?.body === 'string') {
    const reply = new URLSearchParams(init.body)
    process.send?.({
      type: 'slack-reply',
      text: reply.get('text'),
      channel: reply.get('channel'),
      thread: reply.get('thread_ts'),
    })
    return Response.json({ ok: true, ts: '1731000001.000010' })
  }
  if (url.origin === 'https://slack.com') return slack(input, init)
  if (url.href === telegram + 'getMe') return ok({ id: 12345, is_bot: true })
  if (url.href === telegram + 'sendMessage' && typeof init?.body === 'string') {
    process.send?.({ type: 'telegram-reply', body: JSON.parse(init.body) })
    return ok({ message_id: 11 })
  }
  if (url.href === telegram + 'getUpdates' && init?.signal) {
    if (!delivered) {
      delivered = true
      return ok([
        {
          update_id: 100,
          message: {
            chat: { id: 601, type: 'private' },
            from: { id: 601, is_bot: false },
            message_id: 7,
            text: '/task Collect parcel',
          },
        },
      ])
    }
    // Leave the second long poll outstanding until shutdown.
    const signal = init.signal
    return new Promise<Response>((_, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          process.send?.({ type: 'poll-stopped' })
          reject(new Error('Polling stopped.'))
        },
        { once: true },
      )
    })
  }
  throw new Error('Unexpected API call in combined test.')
}
