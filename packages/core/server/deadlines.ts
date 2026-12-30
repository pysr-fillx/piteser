import { AsyncLocalStorage } from 'node:async_hooks'

type DeadlineFactory = (milliseconds: number) => AbortSignal
const deadlines = new AsyncLocalStorage<DeadlineFactory>()

// Keep the production timer native. A replay supplies its own deadline
// factory to its async tasks without replacing AbortSignal process-wide.
export function deadlineSignal(milliseconds: number) {
  const factory = deadlines.getStore()
  return factory ? factory(milliseconds) : AbortSignal.timeout(milliseconds)
}

export function withDeadlines<T>(factory: DeadlineFactory, run: () => T): T {
  return deadlines.run(factory, run)
}
