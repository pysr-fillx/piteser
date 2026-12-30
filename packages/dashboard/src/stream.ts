import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'

// One revision feed per active page. Events contain no source data, and the
// next read always goes back through the paired, account-scoped API.
export function useRevisionStream() {
  const client = useQueryClient()
  const [connection, setConnection] = useState<'connecting' | 'live' | 'offline' | 'unpaired'>(
    'connecting',
  )
  useEffect(() => {
    const stream = new EventSource('/api/events')
    let ended = false
    let timer: number | undefined
    const controller = new AbortController()
    const refresh = () => {
      if (timer !== undefined || document.hidden || ended) return
      timer = window.setTimeout(() => {
        timer = undefined
        void client.invalidateQueries({ queryKey: ['operations'] })
      }, 250)
    }
    const disconnect = () => {
      ended = true
      stream.close()
      window.clearTimeout(timer)
      controller.abort()
    }
    const unpair = () => {
      disconnect()
      client.clear()
      setConnection('unpaired')
    }
    stream.onopen = () => setConnection('live')
    stream.onerror = () => {
      setConnection('offline')
      // Distinguish an expired pairing from an interrupted network.
      void fetch('/api/session', { cache: 'no-store', signal: controller.signal })
        .then(async (response) => {
          if (response.ok && (await response.json()).paired === false) unpair()
        })
        .catch(() => {})
    }
    stream.addEventListener('revision', refresh)
    stream.addEventListener('models', refresh)
    stream.addEventListener('schedule', refresh)
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload()
    }
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('pageshow', restore)
    window.addEventListener('piteser-session-ended', unpair)
    return () => {
      disconnect()
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('pageshow', restore)
      window.removeEventListener('piteser-session-ended', unpair)
    }
  }, [client])
  return connection
}
