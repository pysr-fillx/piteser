import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { AlertCircle, ArrowUpRight, CheckCheck, MessagesSquare, MessageSquare } from 'lucide-react'
import { projectNames, type ProjectKey, type ResultMark, type Workspace } from '@piteser/core'
import { Button, cn } from '@piteser/ui'
import { api, queries } from './api.ts'
import { displayBrief } from './mention.ts'

export type TurnTarget = { threadId: string; turnId: string; side?: 'prompt' | 'reply' }
export type BoardTarget = Pick<ResultMark, 'id' | 'entryId'>
export type UnreadResult = ResultMark & { title: string; project?: ProjectKey | undefined }

export function unreadResults(state: Workspace): UnreadResult[] {
  if (!state.unread?.length) return []
  const chats = new Map(state.threads.filter((t) => t.source === 'web').map((t) => [t.id, t]))
  const posts = new Map(state.discussions.map((p) => [p.id, p]))
  return state.unread.flatMap((item) => {
    const post = item.kind === 'discussion' && posts.get(item.id)
    const target = post
      ? displayBrief(post, state.slackRequests)
      : item.kind === 'thread'
        ? chats.get(item.id)
        : undefined
    return target ? [{ ...item, title: target.title, project: target.project }] : []
  })
}

export function SinceYouLeft({
  state,
  open,
  kind = 'all',
  showEmpty = false,
  limit = 3,
}: {
  state: Workspace
  open: (result: UnreadResult) => void
  kind?: UnreadResult['kind'] | 'all'
  showEmpty?: boolean
  limit?: number
}) {
  const [expanded, expand] = useState(false)
  const items = unreadResults(state).filter((item) => kind === 'all' || item.kind === kind)
  if (!items.length && !showEmpty) return null
  return (
    <section aria-label="Since you left" className="min-w-0 py-1">
      <h3 className="section-label flex items-center gap-2 px-1 pb-1">
        Since you left
        {items.length > 0 && (
          <span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-xs text-indigo-700 tabular-nums dark:text-indigo-300">
            {items.length}
          </span>
        )}
      </h3>
      {!items.length && (
        <p
          role="status"
          className="flex items-center gap-2 px-2 py-3 text-sm text-muted-foreground"
        >
          <CheckCheck className="size-4 shrink-0" />{' '}
          {kind === 'thread'
            ? 'No unread chat replies.'
            : kind === 'discussion'
              ? 'No unread Board results.'
              : 'All caught up on this device and your others.'}
        </p>
      )}
      {(expanded ? items : items.slice(0, limit)).map((item) => {
        const board = item.kind === 'discussion'
        const Icon = item.failed ? AlertCircle : board ? MessagesSquare : MessageSquare
        return (
          <button
            key={item.revision}
            type="button"
            className="flex min-h-11 w-full items-center gap-2 rounded-lg p-1 text-left hover:bg-accent"
            onClick={() => open(item)}
          >
            <Icon
              className={cn(
                'size-4 shrink-0',
                item.failed ? 'text-destructive' : 'text-indigo-700 dark:text-indigo-300',
              )}
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{item.title}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {item.project && projectNames[item.project] + ' · '}
                {board ? 'Board' : 'Private chat'} ·{' '}
                {item.failed ? 'Run failed' : board ? 'Discussion complete' : 'New reply'}
              </span>
            </span>
            <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" />
          </button>
        )
      })}
      {items.length > limit && (
        <Button
          variant="ghost"
          className="min-h-11 px-2 text-sm"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          {expanded ? 'Show fewer' : 'Show all ' + items.length + ' results'}
        </Button>
      )}
    </section>
  )
}

// Observe the answer, not the row containing the prompt. An open dialog,
// a background tab or a loading/streaming answer never acknowledges it.
export function useVisibleResult(
  pane: RefObject<HTMLElement | null>,
  mark: ResultMark | undefined,
  ready: boolean,
) {
  const { kind, id, entryId, revision } = mark ?? {}
  useEffect(() => {
    if (!kind || !id || !revision || !entryId || !ready) return
    const node = pane.current?.querySelector<HTMLElement>(
      '[data-result="' + CSS.escape(entryId) + '"]',
    )
    if (!node) return
    const command = { type: 'result.seen', kind, id, revision } as const
    let visible = false
    let sending = false
    let timer: number | undefined
    function check() {
      window.clearTimeout(timer)
      // A local paired host can be reachable even when the device has no
      // Internet route. The server response decides whether the mark cleared.
      if (!visible || sending || document.hidden || !document.hasFocus()) return
      timer = window.setTimeout(() => {
        if (
          !node?.isConnected ||
          document.hidden ||
          !document.hasFocus() ||
          document.querySelector('[role="dialog"]')
        )
          return
        sending = true
        void api.dispatch(command).then(
          () => queries.invalidateQueries({ queryKey: ['workspace'] }),
          () => {
            // Leave the mark unread and retry on reconnection or a later view.
            sending = false
          },
        )
      }, 450)
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = !!entry?.isIntersecting && entry.intersectionRect.height > 0
        check()
      },
      { threshold: [0, 0.01] },
    )
    observer.observe(node)
    const dialogs = new MutationObserver(check)
    dialogs.observe(document.body, { childList: true })
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    window.addEventListener('blur', check)
    window.addEventListener('online', check)
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
      dialogs.disconnect()
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
      window.removeEventListener('blur', check)
      window.removeEventListener('online', check)
    }
  }, [pane, kind, id, entryId, revision, ready])
}

// A jump is an explicit navigation gesture. Refetches and later runs must
// leave the reader where they scrolled, even when a chat is still streaming.
export function useRevealEntry(
  pane: RefObject<HTMLElement | null>,
  jump: TurnTarget | BoardTarget | undefined,
  ready: boolean,
  reading?: RefObject<boolean>,
) {
  const revealed = useRef<typeof jump>(undefined)
  useLayoutEffect(() => {
    if (!jump || !ready || revealed.current === jump) return
    const key = 'turnId' in jump ? jump.turnId : jump.entryId
    const attribute = 'side' in jump && jump.side === 'prompt' ? 'data-prompt' : 'data-result'
    const node = pane.current?.querySelector<HTMLElement>(
      '[' + attribute + '="' + CSS.escape(key) + '"]',
    )
    if (!node) return
    revealed.current = jump
    node.focus({ preventScroll: true })
    node.scrollIntoView({ block: 'start' })
    if (reading && pane.current) {
      const { scrollHeight, scrollTop, clientHeight } = pane.current
      reading.current = scrollHeight - scrollTop - clientHeight > 80
    }
  }, [pane, jump, ready, reading])
}
