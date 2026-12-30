import type { Channel } from '@piteser/core'
import { createSlackConnector, type SlackSettings } from '@piteser/slack'
import { createTelegramChannel, type TelegramSettings } from '@piteser/telegram'
import { EventStore } from './store.ts'

export async function startListener(
  directory: string,
  slack: SlackSettings | undefined,
  telegram: TelegramSettings | undefined,
) {
  const store = new EventStore(directory)
  const channels: Channel[] = []
  let stopping = false
  const stop = async () => {
    if (stopping) return
    stopping = true
    const results = await Promise.allSettled(channels.map((channel) => channel.stop()))
    if (results.some((r) => r.status === 'rejected')) {
      console.error('A source did not disconnect cleanly.')
      process.exitCode = 1
    }
    store.close()
    if (process.connected) process.disconnect()
  }
  try {
    if (slack) channels.push(await createSlackConnector(slack, store.append))
    if (telegram) channels.push(createTelegramChannel(telegram, store.append))
    for (const channel of channels) await channel.start()
    if (slack) console.log('Receiving Slack events through Socket Mode.')
    if (telegram) console.log('Receiving Telegram private messages.')
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    if (process.send) {
      process.once('disconnect', stop)
      process.send({ type: 'ready' })
    }
  } catch (error) {
    await stop()
    throw error
  }
}
