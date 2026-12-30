import { homedir } from 'node:os'
import { join } from 'node:path'
import { createAuthorizer } from '@piteser/core/authorization'
import { loadPlatform, ownerRun } from './platform.ts'
import { investigate } from './investigate.ts'

try {
  const platform = loadPlatform(
    process.env.PITESER_DATA_DIR?.trim() || join(homedir(), '.local/share/piteser/ingest'),
  )
  const context = ownerRun()
  const [operation, ...args] = process.argv.slice(2)
  if (operation === 'list' && !args.length) {
    const check = createAuthorizer(platform.policy)
    for (const { definition } of platform.tools) {
      const { name, resource } = definition
      console.log(name, resource.id, check(context, definition).allowed ? 'allowed' : 'denied')
    }
  } else if (operation === 'ask' && args.length && platform.model) {
    const answer = await investigate(
      { ...platform, model: platform.model },
      context,
      args.join(' '),
      new AbortController().signal,
    )
    console.log(answer.answer)
  } else throw new Error('Invalid operation')
} catch {
  console.error(
    'Could not run tools. Check setup and grants. Use list, or ask with a configured model.',
  )
  process.exitCode = 1
}
