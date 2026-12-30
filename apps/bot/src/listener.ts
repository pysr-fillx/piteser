import { join } from 'node:path'
import { readSettings, slackVerifier } from '@piteser/slack'
import type { SlackHistory } from '@piteser/core'
import {
  Agent,
  Store,
  connectors,
  projectResearch,
  readSlackTargets,
  specialistContext,
} from '@piteser/agent'
import { createModels, settings } from '@piteser/models'
import { openScribe, type ScribeService } from '@piteser/telegram'
import {
  createChannelHandler,
  createSlackChannel,
  createTelegramChannel,
  readTelegramSettings,
  type Channel,
} from './channels/index.ts'
import { listen, webOptions } from './http/web.ts'
import { ChannelFiles } from './channels/files.ts'
import { createToolProbes } from './operations/tools.ts'
import { monitorReleases } from './announcements/host.ts'

export async function startListener(env: NodeJS.ProcessEnv, directory: string, webOnly: boolean) {
  const telegram = webOnly ? undefined : readTelegramSettings(env)
  const hasSlack = [
    'SLACK_TEAM_ID',
    'SLACK_APP_ID',
    'SLACK_APP_TOKEN',
    'SLACK_BOT_TOKEN',
    'SLACK_OWNER_ID',
  ].some((key) => env[key]?.trim())
  const web = webOnly || env.PITESER_WEB_PORT?.trim() ? webOptions(env) : undefined
  const slack = webOnly || (!hasSlack && (telegram || web)) ? undefined : readSettings(env)
  const models = createModels(settings(env))
  const services = connectors(env)
  services.specialists = specialistContext(directory)
  if (slack) {
    const select = readSlackTargets(join(directory, 'slack-verification.json'))
    if (select) services.slackVerification = { select, verify: slackVerifier(slack) }
    const research = projectResearch(join(directory, 'projects.json'))
    if (research) services.research = research
  }
  const agent = new Agent(new Store(directory), models, services, {
    slack: Boolean(slack),
    telegram: Boolean(telegram),
  })
  const handle = createChannelHandler(agent)
  const channels: Channel[] = []
  let history: SlackHistory<AbortSignal> | undefined
  let server: Awaited<ReturnType<typeof listen>> | undefined
  let scribe: ScribeService | undefined
  let files: ChannelFiles | undefined
  let announcements: Promise<void> | undefined
  let stopping = false
  const stop = async () => {
    if (stopping) return
    stopping = true
    agent.shutdown.abort()
    const results = await Promise.allSettled([
      ...channels.map((channel) => channel.stop()),
      server?.stop(),
      !server ? files?.close() : undefined,
      !server && typeof scribe === 'object' ? scribe.close() : undefined,
      announcements,
    ])
    if (results.some((r) => r.status === 'rejected')) {
      console.error('A channel did not disconnect cleanly.')
      process.exitCode = 1
    }
    await agent.close()
    if (process.connected) process.disconnect()
  }
  try {
    if (web && (slack || telegram)) files = new ChannelFiles(directory)
    if (slack)
      channels.push(
        await createSlackChannel(slack, handle, {
          ...(files ? { files } : {}),
          onMentionTransport: (transport) =>
            agent.slackInbox.bind(
              transport,
              !!web && env.PITESER_SLACK_AUTO_BOARD === '1',
              env.PITESER_SLACK_DECISIONS !== '0',
            ),
          onMention: (mention) => agent.slackInbox.receive(mention),
          onHistory: (reader) => {
            history = reader
          },
        }),
      )
    if (telegram) channels.push(createTelegramChannel(telegram, handle, files ? { files } : {}))
    for (const channel of channels) await channel.start()
    if (web && slack && history) {
      const { teamId, appId, ownerId } = slack
      agent.attachSlackHistory({ teamId, appId, ownerId }, history)
    }
    if (slack) console.log('Socket Mode started. Send ping in the Slack app’s Messages tab.')
    if (telegram) console.log('Telegram private messages enabled.')
    if (web) {
      if (!webOnly) scribe = await openScribe(env, directory)
      server = await listen(agent, {
        ...web,
        toolProbes: createToolProbes(env, models.checkCatalog),
        ...(env.PITESER_OPERATIONS_LOG === '1'
          ? { logOperations: (line: string) => console.log(line) }
          : {}),
        ...(scribe ? { scribe } : {}),
        ...(files ? { channelFiles: files } : {}),
        refresh: () => models.refresh(agent.shutdown.signal),
      })
      console.log(
        'Piteser is listening at ' + server.origin + '. Run npm run pair to connect a device.',
      )
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    if (process.send) {
      process.once('disconnect', stop)
      process.send({ type: 'ready' })
    }
    if (!webOnly) {
      announcements = monitorReleases(
        directory,
        models,
        env,
        agent.shutdown.signal,
        agent.store,
      ).catch(() => console.warn('X announcements stopped. Check the local configuration.'))
    }
  } catch (error) {
    await stop()
    throw error
  }
}
