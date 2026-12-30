import { createIngestor, type Connector } from '@piteser/core'
import { EventStore } from './store.ts'

export async function startListener(
  directory: string,
  connectors: readonly Connector[],
  startWeb?: () => Promise<() => Promise<void>>,
) {
  const store = new EventStore(directory)
  const sources = connectors.map((connector) => ({ connector, sink: createIngestor(store.append) }))
  let stopping = false
  let stopWeb: (() => Promise<void>) | undefined
  const stop = async () => {
    if (stopping) return
    stopping = true
    const results = await Promise.allSettled([
      ...connectors.map((connector) => connector.stop()),
      stopWeb?.(),
    ])
    if (results.some((r) => r.status === 'rejected')) {
      console.error('A source did not disconnect cleanly.')
      process.exitCode = 1
    }
    store.close()
    for (const { connector, sink } of sources) console.log(connector.source, sink.counts)
    if (process.connected) process.disconnect()
  }
  try {
    stopWeb = await startWeb?.()
    for (const { connector, sink } of sources)
      await connector.start(sink.ingest, store.checkpoints(connector.source))
    for (const { source } of connectors) console.log('Receiving ' + source + ' events.')
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    if (process.send) {
      process.once('disconnect', stop)
      process.send({ type: 'ready' })
    }
  } catch (error) {
    await stop()
    throw error
  }
}
