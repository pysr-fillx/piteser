import { homedir } from 'node:os'
import { join } from 'node:path'
import { SetupError } from '@piteser/core'
import { loginScribe } from '@piteser/telegram/personal'

// The interactive login runs separately so the listener never handles login prompts.
process.umask(0o077)
try {
  await loginScribe(
    process.env,
    process.env.PITESER_DATA_DIR?.trim() || join(homedir(), '.local/share/piteser/ingest'),
  )
  console.log(
    'Telegram Personal signed in. Enable PITESER_TDLIB=1 on the paired listener and restart it.',
  )
} catch (error) {
  console.error(error instanceof SetupError ? error.message : 'Telegram Personal login failed.')
  process.exitCode = 1
}
