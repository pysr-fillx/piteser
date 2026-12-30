import { homedir } from 'node:os'
import { join } from 'node:path'
import { SetupError } from '@piteser/core/errors'
import { AgentError } from '@piteser/agent/errors'

const env = process.env
const directory = env.PITESER_DATA_DIR?.trim() || join(homedir(), '.local/share/piteser/agent')

async function doctor() {
  const { readSettings, checkInstallation } = await import('@piteser/slack/installation')
  const check = await checkInstallation(readSettings(env))
  console.log('Bot and workspace verified through Slack auth.test.')
  console.log(
    check.scopesVerified
      ? 'All three required scopes present.'
      : 'Scope metadata unavailable. Check OAuth & Permissions.',
  )
  console.log(
    check.appVerified ? 'Bot app ID matches.' : 'App identity will be checked on incoming events.',
  )
  console.log('Socket Mode and the owner ID still need the live ping test. No message sent.')
}

// The deployer's --doctor process needs only the Slack installation check.
// Load the listener and other command dependencies only when selected.
try {
  switch (process.argv[2]) {
    case '--telegram-login': {
      const { loginScribe } = await import('@piteser/telegram')
      await loginScribe(env, directory)
      console.log('Scribe login complete. Start the combined app with PITESER_TDLIB=1.')
      break
    }
    case '--doctor':
      await doctor()
      break
    case '--unpair-all':
    case '--pair': {
      const { Store } = await import('@piteser/agent')
      const { Sessions } = await import('./http/sessions.ts')
      const store = new Store(directory)
      try {
        const sessions = new Sessions(store)
        if (process.argv[2] === '--unpair-all') {
          sessions.revokeAll()
          console.log('Disconnected all devices and expired outstanding codes.')
        } else {
          console.log('One-time device code (expires in 5 minutes)')
          console.log(sessions.issue())
        }
      } finally {
        store.close()
      }
      break
    }
    case '--providers': {
      const { createModels, settings } = await import('@piteser/models')
      const models = createModels(settings(env))
      await models
        .refresh()
        .catch(() => console.log('Catalog unavailable. Showing configured defaults.'))
      for (const provider of models.providers()) {
        console.log(
          provider.id,
          provider.available ? provider.defaultModel : 'not configured',
          provider.available ? provider.models.length + ' model(s)' : '',
        )
      }
      break
    }
    case '--web-only':
    case undefined: {
      const { startListener } = await import('./listener.ts')
      await startListener(env, directory, process.argv[2] === '--web-only')
      break
    }
    default:
      throw new SetupError(
        'Expected --doctor, --pair, --unpair-all, --providers, --telegram-login or --web-only.',
      )
  }
} catch (error) {
  console.error(
    error instanceof SetupError || error instanceof AgentError
      ? error.message
      : 'Could not start Piteser. Check the configured channels, data directory and provider settings.',
  )
  process.exitCode = 1
}
