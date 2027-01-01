import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Connector } from '@piteser/core'
import { SetupError } from '@piteser/core/errors'
import { checkAws, createAwsConnector, readAwsSettings } from '@piteser/aws'
import { checkGitHub, createGitHubConnector, readGitHubSettings } from '@piteser/github'
import { checkNotion, createNotionConnector, readNotionSettings } from '@piteser/notion'
import { checkInstallation, readSettings } from '@piteser/slack/installation'
import { openSlackDm } from '@piteser/slack/direct'
import { openSlackPersonal, readSlackPersonalSettings } from '@piteser/slack/personal'
import { checkTelegram, createTelegramConnector, readTelegramSettings } from '@piteser/telegram'

const env = process.env

async function ownerInvestigation(
  directory: string,
  slack: ReturnType<typeof readSettings> | undefined,
) {
  const mode = env.PITESER_SLACK_TOOLS?.trim() || 'off'
  if (mode === 'off') return
  if (mode !== 'on') throw new SetupError('Set PITESER_SLACK_TOOLS to on or off.')
  if (!slack?.agent || env.PITESER_TOOLS !== 'on')
    throw new SetupError('Slack tools require PITESER_SLACK_REPLIES=on and PITESER_TOOLS=on.')

  const { loadPlatform, ownerRun } = await import('./platform.ts')
  const { createAuthorizer } = await import('@piteser/core/authorization')
  const installation = slack.teamId + ':' + slack.appId
  const load = () => {
    let platform
    try {
      platform = loadPlatform(directory)
    } catch {
      throw new SetupError('Check tools.json and the PITESER_AGENT settings for Slack tools.')
    }
    if (!platform.model)
      throw new SetupError('Slack tools require PITESER_AGENT_URL and PITESER_AGENT_MODEL.')
    if (platform.settings.slack && platform.settings.slack.accountId !== installation)
      throw new SetupError('The Slack journal target belongs to a different installation.')
    return { ...platform, model: platform.model }
  }

  // Preflight only checks local policy. The executor checks each request again.
  const platform = load()
  const authorize = createAuthorizer(platform.policy)
  const owner = ownerRun()
  if (
    !platform.tools.some(
      ({ definition }) => definition.effect === 'read' && authorize(owner, definition).allowed,
    )
  )
    throw new SetupError('Grant a private read tool to both owner and investigator.')
  return async (prompt: string, signal: AbortSignal) => {
    const { investigate } = await import('./investigate.ts')
    return (await investigate(load(), ownerRun(), prompt, signal)).answer
  }
}

try {
  const command = process.argv[2]
  if (command !== undefined && command !== '--doctor')
    throw new SetupError('Expected --doctor or no arguments.')
  const personal = env.PITESER_TDLIB === '1'
  if (personal && env.PITESER_PAIRED_WEB !== 'on')
    throw new SetupError('Telegram Personal requires the paired HTTPS workspace.')
  const aws = readAwsSettings(env)
  const github = readGitHubSettings(env)
  const notion = readNotionSettings(env)
  const telegram = readTelegramSettings(env)
  const user = readSlackPersonalSettings(env)
  const hasSlack =
    ['SLACK_APP_ID', 'SLACK_APP_TOKEN', 'SLACK_BOT_TOKEN'].some((key) => env[key]?.trim()) ||
    (!user && !!(env.SLACK_TEAM_ID?.trim() || env.SLACK_OWNER_ID?.trim())) ||
    env.PITESER_SLACK_REPLIES?.trim() === 'on'
  if (!hasSlack && !user && !telegram && !personal && !github && !aws && !notion)
    throw new SetupError('Configure Slack, Telegram, GitHub, AWS or Notion in .env.')
  const slack = hasSlack ? readSettings(env) : undefined
  const directory = env.PITESER_DATA_DIR?.trim() || join(homedir(), '.local/share/piteser/ingest')
  const investigateOwner = await ownerInvestigation(directory, slack)
  const slackPersonal = user ? await openSlackPersonal(user) : undefined
  const dm = await openSlackDm(env, slackPersonal)
  const startWeb =
    env.PITESER_PAIRED_WEB === 'on'
      ? (await import('../../web/server/listen.ts')).pairedWeb(directory, slackPersonal, dm)
      : undefined

  if (command === '--doctor') {
    if (dm) console.log('Reviewed DM replies verified for the Slack Personal owner.')
    if (slackPersonal)
      console.log(
        'Slack Personal workspace, owner and read-only user scopes verified. No history read.',
      )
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
      if (investigateOwner)
        console.log('Private Slack owner tools configured. No tools or models called.')
    }
    if (telegram) {
      await checkTelegram(telegram)
      console.log('Telegram bot verified through getMe.')
    }
    if (personal) {
      const { nativeVersion } = await import('@piteser/telegram/personal')
      console.log(
        'Telegram Personal library verified (TDLib ' +
          (await nativeVersion()) +
          '). Sign-in is checked separately in the paired app.',
      )
    }
    if (github) {
      const count = await checkGitHub(github)
      console.log('GitHub CLI verified access to ' + count + ' configured repositories.')
    }
    if (aws) {
      const { profiles, pairs, unavailable } = await checkAws(aws)
      const coverage =
        profiles === 1
          ? '1 profile covering ' + pairs + (pairs === 1 ? ' region' : ' regions')
          : profiles + ' profiles covering ' + pairs + ' profile and region pairs'
      console.log(
        'AWS CLI profile identities verified for ' +
          coverage +
          '. Activity permissions are checked independently while polling.',
      )
      if (unavailable)
        console.warn(
          'AWS discovery could not verify ' +
            unavailable +
            (unavailable === 1 ? ' selection.' : ' selections.') +
            ' Check sign-ins and region access. The listener retries each cycle.',
        )
    }
    if (notion) {
      await checkNotion(notion)
      console.log(
        'Notion connection verified. Pages: ' +
          notion.pages.length +
          ', databases: ' +
          notion.databases.length +
          '.',
      )
    }
    console.log('No message sent. Start the listener to receive events.')
  } else {
    const { startListener } = await import('./listener.ts')
    const connectors: Connector[] = []
    if (slack) {
      const { createSlackConnector } = await import('@piteser/slack')
      connectors.push(createSlackConnector(slack, { investigateOwner }))
    }
    if (telegram) connectors.push(createTelegramConnector(telegram))
    if (github) connectors.push(createGitHubConnector(github))
    if (aws) connectors.push(createAwsConnector(aws))
    if (notion) connectors.push(createNotionConnector(notion))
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
