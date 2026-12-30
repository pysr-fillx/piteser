// Each domain owns its own instance. Call publish only after durable commit.
// A broken subscriber must not turn a committed command into a failed request.
export class EventBus<T> {
  private readonly listeners = new Set<(event: T) => void>()

  subscribe(listener: (event: T) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  publish(event: T) {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        this.listeners.delete(listener)
      }
    }
  }

  clear() {
    this.listeners.clear()
  }
}
