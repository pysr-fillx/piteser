import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Sessions } from '../../apps/bot/src/http/sessions.ts'
import { listen } from '../../apps/bot/src/http/web.ts'
import { syntheticOperations } from './seed.ts'

// No live data directory, .env, network transports or production credentials.
const root = await mkdtemp(join(tmpdir(), 'piteser-operations-'))
try {
  const demo = await syntheticOperations(root)
  try {
    const server = await listen(demo.agent, { ...demo.options, port: 0 })
    try {
      const sessions = new Sessions(demo.agent.store)
      console.log('Simulated messages, execution and delivery. No live services.')
      console.log('Pair at ' + server.origin + ' and choose Work in the sidebar.')
      const issue = () => console.log('Local demo pairing code', sessions.issue())
      issue()
      if (process.stdin.isTTY) {
        console.log('Press Enter for another pairing code. Ctrl+C closes the demo.')
        process.stdin.on('data', issue)
      }
      await new Promise<void>((resolve) => {
        process.once('SIGINT', resolve)
        process.once('SIGTERM', resolve)
      })
      process.stdin.off('data', issue)
      process.stdin.pause()
    } finally {
      await server.stop()
    }
  } finally {
    await demo.close()
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
