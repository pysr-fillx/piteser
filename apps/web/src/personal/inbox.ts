import { useEffect, useState } from 'react'
import type { InboxEntry } from '@piteser/telegram/personal'
import { periods, type RequestParams } from '../../contract.ts'
import { personal, type Status } from './api.ts'

type Inbox = { entries: InboxEntry[]; partial: boolean }

// Keep the private view out of the journal cache and router. Invalidate on
// permission changes even when the user has paused ordinary feed refreshes.
export function usePersonalInbox(params: RequestParams, seconds: number, refresh: number) {
  const [data, setData] = useState<Inbox>()
  const [error, setError] = useState(false)
  const enabled = params.source === 'all' && (params.kind === 'all' || params.kind === 'dm')
  useEffect(() => {
    if (!enabled) {
      setData(undefined)
      setError(false)
      return
    }
    let pending: AbortController | undefined
    let previous: Status | undefined
    let loaded = 0
    async function update() {
      if (document.hidden) {
        pending?.abort()
        pending = undefined
        previous = undefined
        setData(undefined)
        return
      }
      if (pending) return
      const controller = new AbortController()
      pending = controller
      try {
        const status = await personal<Status>('/status', undefined, controller.signal)
        if (controller.signal.aborted) return
        if (status.status !== 'ready' || previous?.revision !== status.revision) {
          setData(undefined)
          previous = undefined
        }
        if (status.status !== 'ready') {
          setError(status.status === 'unavailable')
          return
        }
        if (
          previous &&
          (!seconds || (previous.activity === status.activity && Date.now() - loaded < 60000))
        )
          return
        const inbox = await personal<Inbox>('/inbox', undefined, controller.signal)
        if (controller.signal.aborted) return
        setData(inbox)
        setError(false)
        previous = status
        loaded = Date.now()
      } catch {
        if (!controller.signal.aborted) {
          previous = undefined
          setData(undefined)
          setError(true)
        }
      } finally {
        if (pending === controller) pending = undefined
      }
    }
    void update()
    const timer = window.setInterval(update, Math.min(seconds || 10, 10) * 1000)
    document.addEventListener('visibilitychange', update)
    return () => {
      pending?.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [enabled, seconds, refresh])
  const start = params.range ? Date.now() - periods[params.range].minutes * 60000 : 0
  const query = params.q.trim().toLowerCase()
  const entries =
    enabled && data
      ? data.entries.filter(
          (item) =>
            item.createdAt >= start &&
            (params.kind !== 'dm' || item.type === 'private') &&
            [item.chat, item.text, item.sender].some((field) =>
              field.toLowerCase().includes(query),
            ),
        )
      : []
  return { entries, error: enabled && error, partial: enabled && data?.partial }
}
