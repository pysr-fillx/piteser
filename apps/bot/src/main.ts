import { readSettings, SetupError, checkInstallation, createSlackConnector } from '@piteser/slack'
import { onMessage } from '@piteser/core'

try {
  const settings = readSettings(process.env)
  if (process.argv.includes('--doctor')) {
    const check = await checkInstallation(settings)
    console.log('Bot and workspace verified through Slack auth.test.')
    console.log(
      check.scopesVerified
        ? 'All three required scopes present.'
        : 'Scope metadata unavailable. Check OAuth & Permissions.',
    )
    console.log(
      check.appVerified
        ? 'Bot app ID matches.'
        : 'App identity will be checked on incoming events.',
    )
    console.log('Socket Mode and the owner ID still need the live ping test. No message sent.')
  } else {
    const slack = await createSlackConnector(settings, onMessage)
    await slack.start()
    console.log('Socket Mode started. Send ping in the Slack app’s Messages tab.')
    let stopping = false
    const stop = async () => {
      if (stopping) return
      stopping = true
      try {
        await slack.stop()
      } catch {
        console.error('Slack shutdown failed.')
        process.exitCode = 1
      } finally {
        // An active disconnect listener keeps Node's IPC channel referenced.
        if (process.connected) process.disconnect()
      }
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    if (process.send) {
      process.once('disconnect', stop)
      process.send({ type: 'ready' })
    }
  }
} catch (error) {
  console.error(
    error instanceof SetupError
      ? error.message
      : 'Could not start Slack. Check Socket Mode and the matching app token with connections:write.',
  )
  process.exitCode = 1
}
