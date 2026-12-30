import { useState } from 'react'
import { Search } from 'lucide-react'
import type { Receipt } from '../../contract.ts'
import type { WorkRow } from '../../work-contract.ts'
import type { Names } from '../components/message-format.ts'
import { Button } from '../components/ui/button.tsx'
import { useWorkList } from './data.ts'
import { excerpt } from './parts.tsx'

export type DialogProps = { onClose: () => void; onSaved: (id: number) => void; sample?: Names }
export function suggestion(message: Receipt, sample: Names) {
  const event =
    message.source === 'slack' && message.kind === 'mention'
      ? { ...message, text: message.text.replace(/^\s*<@[UW][A-Z0-9]+>\s*/, '') }
      : message
  return excerpt(event, sample).slice(0, 1000).toWellFormed()
}
export function field(data: FormData, key: string) {
  const value = data.get(key)
  return typeof value === 'string' ? value.trim() : ''
}

export function Actions({
  save,
  label,
  onClose,
}: {
  save: { isPending: boolean; error: Error | null }
  label: string
  onClose: () => void
}) {
  return (
    <>
      {save.error && (
        <p role="alert" className="notice">
          {save.error.message}
        </p>
      )}
      <div className="work-actions">
        <Button type="button" disabled={save.isPending} onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="solid" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : label}
        </Button>
      </div>
    </>
  )
}

export function ExpectedResponse({ value }: { value?: string | undefined }) {
  return (
    <label>
      Expected response
      <textarea
        name="expectedResponse"
        rows={2}
        maxLength={1000}
        defaultValue={value}
        placeholder="Optional · What would answer this request?"
      />
    </label>
  )
}

export function WorkPicker({
  exclude,
  onChoose,
}: {
  exclude?: number | null
  onChoose: (row: WorkRow) => void
}) {
  const [q, setQ] = useState('')
  const work = useWorkList('all', q)
  const rows = work.data?.pages.flatMap((p) => p.rows).filter((row) => row.id !== exclude)
  return (
    <>
      <label className="search">
        <Search size={15} />
        <input
          type="search"
          aria-label="Find work"
          maxLength={200}
          placeholder="Search by title or ID"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </label>
      <div className="work-options">
        {rows?.map((r) => (
          <button key={r.id} type="button" onClick={() => onChoose(r)}>
            W-{r.id} · {r.title}
          </button>
        ))}
        {work.isError ? (
          <p role="alert">Couldn’t load work.</p>
        ) : work.isPending ? (
          <p>Loading…</p>
        ) : (
          !rows?.length && <p>No matching work.</p>
        )}
        {work.hasNextPage && (
          <Button type="button" onClick={() => void work.fetchNextPage()}>
            Load more
          </Button>
        )}
      </div>
    </>
  )
}
