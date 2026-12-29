import { useEffect, useRef, useState } from 'react'
import { Quote, Search, X } from 'lucide-react'
import { Button } from '@piteser/ui'
import type { HistoryPage, Workspace } from '@piteser/core'
import { api } from './api.ts'
import type { TurnTarget } from './continuity.tsx'

type Props = {
  query: string
  open: (target: TurnTarget, quote?: string) => void
  state: Workspace
}

export function HistorySearch(props: Props) {
  return <SearchMessages key={props.query} {...props} />
}

// Transient only. Search text and excerpts never enter URLs, browser storage,
// the service worker cache, or the model's context without an explicit send.
function SearchMessages({ query, open, state }: Props) {
  const [results, show] = useState<HistoryPage>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => request.current?.abort(), [])
  const titles = new Map(
    state.threads.filter((t) => t.source === 'web').map((t) => [t.id, t.title]),
  )
  const hits = results?.hits.filter((hit) => titles.has(hit.threadId))
  async function search() {
    const controller = new AbortController()
    request.current = controller
    setError('')
    setBusy(true)
    try {
      const page = await api.searchHistory({ query, after: results?.next }, controller.signal)
      if (!controller.signal.aborted)
        show({ ...page, hits: [...(results?.hits ?? []), ...page.hits] })
    } catch (failure) {
      if (!controller.signal.aborted) setError((failure as Error).message)
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  if (query.length > 120)
    return (
      <p className="px-2 py-3 text-xs text-muted-foreground">
        Use up to 120 characters to search private messages.
      </p>
    )
  return (
    <section aria-label="Private message history" className="border-b pb-1">
      {!results ? (
        <Button
          variant="ghost"
          className="min-h-11 w-full justify-start px-2 text-indigo-700 dark:text-indigo-300"
          disabled={busy}
          onClick={() => void search()}
        >
          <Search /> {busy ? 'Searching private chats…' : 'Search messages'}
        </Button>
      ) : (
        <>
          <div className="flex items-center justify-between pl-2">
            <h3 className="section-label">Private messages</h3>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Close message results"
              onClick={() => {
                request.current?.abort()
                setBusy(false)
                show(undefined)
                setError('')
              }}
            >
              <X />
            </Button>
          </div>
          {!hits?.length && (
            <p role="status" className="px-2 pb-3 text-sm text-muted-foreground">
              No matching private messages.
            </p>
          )}
          {hits?.map(({ threadId, turnId, side, before, match, after, createdAt }) => {
            const target = { threadId, turnId, side }
            const title = titles.get(threadId)!
            const label = side === 'prompt' ? 'Your message' : 'Reply'
            return (
              <div className="mb-2 rounded-2xl bg-secondary/70" key={turnId + ':' + side}>
                <button
                  type="button"
                  className="block min-h-11 w-full rounded-2xl px-3 pt-2.5 pb-1 text-left hover:bg-accent"
                  onClick={() => open(target)}
                >
                  <span className="block truncate text-sm font-medium">{title}</span>
                  <span className="block text-xs text-muted-foreground">
                    {label} · {new Date(createdAt).toLocaleDateString()}
                  </span>
                  <span className="mt-1 block text-sm wrap-anywhere whitespace-pre-wrap">
                    {before}
                    <mark className="rounded bg-indigo-500/20 text-foreground">{match}</mark>
                    {after}
                  </span>
                </button>
                <Button
                  variant="ghost"
                  className="min-h-11 w-full justify-start rounded-2xl text-xs text-indigo-700 dark:text-indigo-300"
                  onClick={() =>
                    open(target, '> ' + (before + match + after).replace(/\n/g, '\n> '))
                  }
                >
                  <Quote /> Quote in this chat
                </Button>
              </div>
            )
          })}
          {results.next && (
            <Button
              variant="ghost"
              className="min-h-11 w-full"
              disabled={busy}
              onClick={() => void search()}
            >
              {busy ? 'Searching…' : 'Show more matches'}
            </Button>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="px-2 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}
