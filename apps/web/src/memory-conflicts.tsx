import { useState } from 'react'
import { ChevronDown, NotebookPen } from 'lucide-react'
import { Button, cn } from '@piteser/ui'
import type { MemoryConflict, Workspace } from '@piteser/core'
import type { Dispatch } from './tools.tsx'

const source = { web: 'Private chat', slack: 'Slack', telegram: 'Telegram' }

export function MemoryConflicts({ state, dispatch }: { state: Workspace; dispatch: Dispatch }) {
  const conflicts = state.memoryConflicts
  if (!conflicts?.length) return null
  return (
    <section
      aria-label="Review memory changes"
      className="min-w-0 rounded-2xl border border-indigo-500/25 bg-indigo-500/5 px-3 py-2"
    >
      <h3 className="flex items-center gap-2 py-1 text-sm font-semibold">
        <NotebookPen className="size-4 shrink-0 text-indigo-700 dark:text-indigo-300" />
        Review memory changes
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">
          {conflicts.length}
        </span>
      </h3>
      <p className="pb-1 text-[13px] leading-relaxed text-muted-foreground">
        Piteser keeps the saved version until you choose.
      </p>
      <div className="divide-y">
        {conflicts.map((item) => {
          const current = state.memories.find((memory) => memory.id === item.id)
          return (
            current && (
              <Choice key={item.revision} item={item} current={current.text} dispatch={dispatch} />
            )
          )
        })}
      </div>
    </section>
  )
}

function Choice({
  item,
  current,
  dispatch,
}: {
  item: MemoryConflict
  current: string
  dispatch: Dispatch
}) {
  const [expanded, expand] = useState(false)
  const [busy, wait] = useState(false)
  async function choose(choice: 'keep' | 'replace') {
    wait(true)
    await dispatch({ type: 'memory.resolve', id: item.id, revision: item.revision, choice })
    wait(false)
  }
  return (
    <div>
      <button
        type="button"
        className="flex min-h-11 w-full items-center gap-2 rounded-lg text-left text-sm font-medium"
        aria-expanded={expanded}
        onClick={() => expand(!expanded)}
      >
        <span className="min-w-0 flex-1 truncate">{current}</span>
        <ChevronDown className={cn('size-4 shrink-0', expanded && 'rotate-180')} />
      </button>
      {expanded && (
        <div className="space-y-2 pb-2 text-sm wrap-anywhere">
          <div className="rounded-xl bg-background p-3">
            <p className="text-xs text-muted-foreground">Saved memory</p>
            <p className="mt-1">{current}</p>
            <p className="mt-3 text-xs text-indigo-700 dark:text-indigo-300">
              New statement · {source[item.source]} ·{' '}
              {new Date(item.createdAt).toLocaleDateString()}
            </p>
            <p className="mt-1">{item.proposed}</p>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Replacing saves the new text as your own note. It stays if you delete the chat.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              className="min-h-11 flex-1"
              variant="outline"
              disabled={busy}
              onClick={() => void choose('keep')}
            >
              Keep saved
            </Button>
            <Button
              className="min-h-11 flex-1"
              disabled={busy}
              onClick={() => void choose('replace')}
            >
              Replace
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
