import { useState } from 'react'
import { ChevronDown, Notebook, Pencil, Search, Trash2 } from 'lucide-react'
import type { Memory, Workspace } from '@piteser/core'
import { Button, cn } from '@piteser/ui'
import { MemoryHistory } from './memory-history.tsx'
import { MemoryConflicts } from './memory-conflicts.tsx'
import type { Dispatch } from './tools.tsx'

const source = { web: 'private chat', slack: 'Slack', telegram: 'Telegram' }
const pageSize = 40

export function Memories({ state, dispatch }: { state: Workspace; dispatch: Dispatch }) {
  const [value, setValue] = useState('')
  const [query, setQuery] = useState('')
  const [visible, setVisible] = useState(pageSize)
  const [busy, setBusy] = useState(false)
  const enabled = state.automaticMemory
  const supported = enabled !== undefined
  const needle = supported ? query.trim().toLowerCase() : ''
  const items = needle
    ? state.memories.filter((item) => item.text.toLowerCase().includes(needle))
    : state.memories
  async function toggle() {
    setBusy(true)
    await dispatch({ type: 'memory.automatic', enabled: !enabled })
    setBusy(false)
  }
  async function add() {
    setBusy(true)
    if (await dispatch({ type: 'memory.save', text: value })) {
      setValue('')
      setQuery('')
    }
    setBusy(false)
  }
  return (
    <div className="space-y-3">
      {supported && (
        <div>
          <button
            role="switch"
            aria-checked={enabled}
            aria-describedby="learning-description"
            className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg text-sm font-semibold"
            disabled={busy}
            onClick={() => void toggle()}
          >
            Automatic memory
            <span
              aria-hidden="true"
              className={cn(
                'w-11 shrink-0 rounded-full p-0.5',
                enabled ? 'bg-primary' : 'bg-muted-foreground',
              )}
            >
              <span
                className={cn(
                  'block size-5 rounded-full bg-background motion-safe:transition-transform',
                  enabled && 'translate-x-5',
                )}
              />
            </span>
          </button>
          <p
            id="learning-description"
            className="text-[13px] leading-relaxed text-muted-foreground"
          >
            {enabled
              ? 'Piteser learns facts and preferences from your new private messages.'
              : 'Learning is paused. You can still save memories yourself.'}{' '}
            Piteser can recall relevant saved notes. Project chats neither use nor update personal
            memory.
          </p>
        </div>
      )}
      <MemoryConflicts state={state} dispatch={dispatch} />
      {state.memoryHistory && (
        <MemoryHistory
          key={String(enabled)}
          disabled={!enabled || busy}
          revision={state.revision}
          dispatch={dispatch}
          onSaved={() => {
            setQuery('')
            setVisible(pageSize)
          }}
        />
      )}
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void add()
        }}
      >
        <input
          aria-label="New memory"
          className="field h-11"
          value={value}
          required
          disabled={busy}
          maxLength={2000}
          onChange={(e) => setValue(e.target.value)}
          placeholder="What should I remember?"
        />
        <Button className="h-11" disabled={!value.trim() || busy}>
          Save
        </Button>
      </form>
      {!state.memories.length ? (
        <p className="py-6 text-center text-sm text-muted-foreground">No saved memories yet.</p>
      ) : (
        <>
          {supported && (
            <div className="relative">
              <Search className="pointer-events-none absolute top-3.5 left-3 size-4 text-muted-foreground" />
              <input
                type="search"
                className="field h-11 pl-9"
                aria-label="Search memories"
                placeholder="Search memories"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setVisible(pageSize)
                }}
              />
            </div>
          )}
          <div className="divide-y">
            {!items.length && (
              <p role="status" className="py-4 text-center text-sm text-muted-foreground">
                No matching memories.
              </p>
            )}
            {(supported ? items.slice(0, visible) : items).map((item) => (
              <MemoryRow key={item.id} item={item} editable={supported} dispatch={dispatch} />
            ))}
          </div>
          {supported && items.length > visible && (
            <Button
              className="h-11 w-full"
              variant="outline"
              onClick={() => setVisible(visible + pageSize)}
            >
              Show more memories
            </Button>
          )}
        </>
      )}
    </div>
  )
}

function MemoryRow({
  item,
  editable,
  dispatch,
}: {
  item: Memory
  editable: boolean
  dispatch: Dispatch
}) {
  const [action, setAction] = useState<{ expected: string; draft?: string }>()
  const [busy, setBusy] = useState(false)
  async function confirm(expected: string, draft?: string) {
    setBusy(true)
    const ok = await dispatch(
      draft === undefined
        ? { type: 'memory.forget', id: item.id, expected }
        : { type: 'memory.update', id: item.id, expected, text: draft },
    )
    if (ok) setAction(undefined)
    setBusy(false)
  }
  const note = (
    <div className="min-w-0 flex-1">
      <p className="text-[15px] leading-relaxed whitespace-pre-wrap text-foreground">{item.text}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {item.learned ? 'Learned from ' + source[item.learned.source] : 'Saved by you'}
      </p>
    </div>
  )
  if (!action)
    return (
      <div className="flex items-center py-2 text-muted-foreground">
        {note}
        {editable && (
          <Button
            size="icon"
            variant="ghost"
            aria-label={'Edit ' + item.text}
            onClick={() => setAction({ expected: item.text, draft: item.text })}
          >
            <Pencil />
          </Button>
        )}
        <Button
          size="icon"
          variant="ghost"
          aria-label={'Remove ' + item.text}
          onClick={() => setAction({ expected: item.text })}
        >
          <Trash2 />
        </Button>
      </div>
    )
  const { expected, draft } = action
  const changed = item.text !== expected
  return (
    <form
      className="space-y-2 py-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (!changed) void confirm(expected, draft)
      }}
    >
      {draft === undefined ? (
        note
      ) : (
        <>
          <textarea
            autoFocus
            aria-label="Edit memory"
            className="field block py-2"
            value={draft}
            maxLength={2000}
            required
            disabled={busy}
            onChange={(e) => setAction({ expected, draft: e.target.value })}
          />
          {item.learned && (
            <p className="text-xs text-muted-foreground">
              Edited memories stay when you delete the chat.
            </p>
          )}
        </>
      )}
      {changed && (
        <p role="alert" className="text-sm text-destructive">
          This memory changed. Cancel to see the latest version.
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          className="h-11"
          variant="ghost"
          disabled={busy}
          onClick={() => setAction(undefined)}
        >
          Cancel
        </Button>
        <Button
          className="h-11"
          variant={draft === undefined ? 'destructive' : 'default'}
          disabled={
            busy || changed || (draft !== undefined && (!draft.trim() || draft.trim() === expected))
          }
        >
          {draft === undefined ? 'Forget' : 'Save changes'}
        </Button>
      </div>
    </form>
  )
}

export function MemoryReceipt({
  turnId,
  items,
  dispatch,
}: {
  turnId: string
  items: readonly Memory[]
  dispatch: Dispatch
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  async function forget(item: Memory) {
    setBusy(true)
    await dispatch({
      type: 'memory.forget',
      id: item.id,
      expected: item.text,
      learnedTurnId: turnId,
    })
    setBusy(false)
  }
  return (
    <>
      <Button
        variant="ghost"
        className="h-11 gap-1.5 rounded-full text-xs text-muted-foreground"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Notebook className="size-3.5" /> Saved to memory
        <ChevronDown className={cn('size-3.5', open && 'rotate-180')} />
      </Button>
      {open && (
        <div className="ml-3 min-w-0 basis-full divide-y rounded-xl bg-secondary/60 px-3">
          {items.map((item) => (
            <div key={item.id} className="flex items-center gap-2 py-1 text-sm">
              <span className="min-w-0 flex-1 whitespace-pre-wrap">{item.text}</span>
              <Button
                variant="ghost"
                className="h-11 px-2 text-destructive"
                aria-label={'Forget ' + item.text}
                disabled={busy}
                onClick={() => void forget(item)}
              >
                Forget
              </Button>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
