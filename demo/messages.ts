import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seedOperations } from '../apps/web/server/example.ts'
import { listen } from '../apps/web/server/listen.ts'
import { labels, seedJournal } from './journal.ts'

const directory = await mkdtemp(join(tmpdir(), 'piteser-messages-'))
try {
  await seedJournal(directory, Date.now())
  await seedOperations(directory)
  const server = listen(directory, labels)
  await new Promise<void>((resolve) => {
    const stop = () => server.close(() => resolve())
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
} finally {
  await rm(directory, { recursive: true, force: true })
}
