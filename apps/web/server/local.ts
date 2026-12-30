import { EventStore } from '../../bot/src/store.ts'
import { hasTimers, readJournal } from './read.ts'

export function writeJournal<T>(directory: string, apply: (store: EventStore) => T) {
  const store = new EventStore(directory)
  try {
    return apply(store)
  } finally {
    store.close()
  }
}

// Sleep until the next deadline. Rebuild the wake-up from SQLite at startup
// so a closed tab or server restart cannot lose pending events.
export function startTimers(directory: string) {
  let timeout: NodeJS.Timeout | undefined
  function refresh() {
    clearTimeout(timeout)
    try {
      const next = readJournal(directory, (db) =>
        hasTimers(db) ? db.prepare('SELECT min(due_at) AS due FROM timers').get()?.due : null,
      )
      if (next == null) return
      const delay = Number(next) - Date.now()
      if (delay <= 0) {
        writeJournal(directory, (store) => store.fireDueTimers())
        refresh()
        return
      }
      timeout = setTimeout(refresh, Math.min(delay, 2_147_483_647))
    } catch {
      console.error('Could not check scheduled events. Retrying in five seconds.')
      timeout = setTimeout(refresh, 5000)
    }
  }
  refresh()
  return { refresh, stop: () => clearTimeout(timeout) }
}
