import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Connector } from '@piteser/core'
import { SetupError } from '@piteser/core/errors'
import { checkInstallation, readSettings } from '@piteser/slack/installation'
import { checkTelegram, createTelegramConnector, readTelegramSettings } from '@piteser/telegram'

const env = process.env

try {
  const command = process.argv[2]
  if (command !== undefined && command !== '--doctor')
    throw new SetupError('Expected --doctor or no arguments.')
  const telegram = readTelegramSettings(env)
  const hasSlack =
    ['SLACK_TEAM_ID', 'SLACK_APP_ID', 'SLACK_APP_TOKEN', 'SLACK_BOT_TOKEN', 'SLACK_OWNER_ID'].some(
      (key) => env[key]?.trim(),
    ) || env.PITESER_SLACK_REPLIES?.trim() === 'on'
  if (!hasSlack && !telegram) throw new SetupError('Configure Slack or Telegram in .env.')
  const slack = hasSlack ? readSettings(env) : undefined
  const directory = env.PITESER_DATA_DIR?.trim() || join(homedir(), '.local/share/piteser/ingest')
  const startWeb =
    env.PITESER_PAIRED_WEB === 'on'
      ? (await import('../../web/server/listen.ts')).pairedWeb(directory)
      : undefined

  if (command === '--doctor') {
    if (slack) {
      const check = await checkInstallation(slack)
      console.log('Bot and workspace verified through Slack auth.test.')
      console.log(
        check.scopesVerified
          ? slack.agent
            ? 'Slack read and chat:write scopes verified. Agent replies enabled.'
            : 'Required read scopes present.'
          : 'Scope metadata unavailable. Check OAuth & Permissions.',
      )
      if (!check.appVerified) console.log('App identity will be checked on incoming events.')
    }
    if (telegram) {
      await checkTelegram(telegram)
      console.log('Telegram bot verified through getMe.')
    }
    console.log('No message sent. Start the listener to receive events.')
  } else {
    const { startListener } = await import('./listener.ts')
    const connectors: Connector[] = []
    if (slack) {
      const { createSlackConnector } = await import('@piteser/slack')
      connectors.push(createSlackConnector(slack))
    }
    if (telegram) connectors.push(createTelegramConnector(telegram))
    await startListener(directory, connectors, startWeb)
  }
} catch (error) {
  console.error(
    error instanceof SetupError
      ? error.message
      : 'Could not start Piteser. Check the configured sources and event directory.',
  )
  process.exitCode = 1
}
