import { readFile, writeFile } from 'node:fs/promises'

const template = await readFile(new URL('../../../.env.example', import.meta.url), 'utf8')
try {
  await writeFile('.env', template, { flag: 'wx', mode: 0o600 })
  console.log(
    'Created .env. Configure Slack, Telegram, GitHub, AWS or Notion privately, then run npm run doctor.',
  )
} catch (error) {
  if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
  console.log('Kept your existing .env unchanged.')
}
