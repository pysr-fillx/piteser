import { useEffect, useState } from 'react'
import { History } from 'lucide-react'
import type { MemoryHistoryPreview } from '@piteser/core'
import { Button, Panel } from '@piteser/ui'
import { api } from './api.ts'
import type { Dispatch } from './tools.tsx'

const source = { web: 'Private chat', slack: 'Slack', telegram: 'Telegram' }
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const memories = (count: number) => count + (count === 1 ? ' memory' : ' memories')

type Props = { revision: number; dispatch: Dispatch }

export function MemoryHistory({
  disabled,
  revision,
  dispatch,
  onSaved,
}: Props & { disabled: boolean; onSaved: () => void }) {
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState('')
  return (
    <div>
      <Button
        className="h-11 w-full"
        variant="outline"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => {
          setResult('')
          setOpen(true)
        }}
      >
        <History /> Review past chats
      </Button>
      {result && (
        <p role="status" className="mt-2 text-sm text-muted-foreground">
          {result}
        </p>
      )}
      {open && (
        <Review
          revision={revision}
          dispatch={dispatch}
          close={(message) => {
            setOpen(false)
            if (message) {
              onSaved()
              setResult(message)
            }
          }}
        />
      )}
    </div>
  )
}

function Review({ revision, dispatch, close }: Props & { close: (message?: string) => void }) {
  const [preview, setPreview] = useState<MemoryHistoryPreview>()
  const [ids, select] = useState<string[]>([])
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const [saving, setSaving] = useState(false)

  // Keep suggestions in this review only. Closing or pausing discards the result.
  useEffect(() => {
    const controller = new AbortController()
    api
      .memoryHistory(controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return
        setPreview(data)
        select(data.candidates.map((item) => item.id))
      })
      .catch((cause: Error) => {
        if (!controller.signal.aborted) setError(cause.message)
      })
    return () => controller.abort()
  }, [attempt])

  const stale = !saving && preview && revision > preview.revision
  const problem = stale ? 'Your workspace changed. Check past chats again.' : error
  const all = ids.length === preview?.candidates.length
  const skip = preview?.more && ids.length === 0
  function reload() {
    setPreview(undefined)
    setError('')
    retry((n) => n + 1)
  }
  async function save() {
    if (!preview || problem || (!ids.length && !skip) || saving) return
    setSaving(true)
    const ok = await dispatch({
      type: skip ? 'memory.skip' : 'memory.import',
      revision: preview.revision,
      ids: skip ? preview.candidates.map((item) => item.id) : ids,
    })
    setSaving(false)
    if (!ok) setError('Couldn’t confirm the changes. Review past chats again.')
    else if (skip) reload()
    else
      close('Saved ' + memories(ids.length) + '.' + (preview.more ? ' Review again for more.' : ''))
  }
  return (
    <Panel title="Review past chats" close={() => !saving && close()}>
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        This review checks only your private messages to Piteser in this app. It runs on your server
        without contacting a model.
      </p>
      {problem ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {problem}
        </p>
      ) : !preview ? (
        <p role="status" className="mt-3 text-sm">
          Checking past chats…
        </p>
      ) : (
        <>
          <div className="flex min-h-11 items-center justify-between gap-2 text-sm">
            <p role="status">
              Checked {preview.checked.toLocaleString()}{' '}
              {preview.checked === 1 ? 'message' : 'messages'}.
            </p>
            {!!preview.candidates.length && (
              <Button
                className="h-11 px-2"
                variant="ghost"
                disabled={saving}
                onClick={() => select(all ? [] : preview.candidates.map((item) => item.id))}
              >
                {all ? 'Clear all' : 'Select all'}
              </Button>
            )}
          </div>
          {preview.more && (
            <p className="pb-2 text-xs text-muted-foreground">
              Showing {preview.candidates.length} suggestions. Review again after saving to see
              more.
            </p>
          )}
          {!preview.candidates.length && (
            <p role="status" className="text-sm">
              No new memories found. Piteser looks for clear facts and preferences and skips
              questions and one-time requests.
            </p>
          )}
          {preview.candidates.map((item) => (
            <label
              key={item.id}
              className="flex min-h-11 cursor-pointer items-start gap-3 border-t py-3"
            >
              <input
                type="checkbox"
                aria-label={item.text}
                className="mt-0.5 size-5 shrink-0 scroll-mb-28 accent-primary"
                checked={ids.includes(item.id)}
                disabled={saving}
                onChange={(event) =>
                  select(
                    event.target.checked ? [...ids, item.id] : ids.filter((id) => id !== item.id),
                  )
                }
              />
              <span className="min-w-0">
                <span className="block text-[15px] leading-relaxed whitespace-pre-wrap">
                  {item.text}
                </span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {source[item.source]} · {date.format(item.createdAt)}
                </span>
              </span>
            </label>
          ))}
        </>
      )}
      <div className="sticky -bottom-5 -mb-5 border-t bg-background pt-3 pb-5">
        {!problem && !!preview?.candidates.length && (
          <p className="mb-2 text-xs text-muted-foreground">
            {skip
              ? 'Skipping dismisses all of these suggestions permanently.'
              : 'When you save, unchecked suggestions won’t appear in future reviews.'}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button className="h-11" variant="ghost" disabled={saving} onClick={() => close()}>
            Cancel
          </Button>
          {problem ? (
            <Button className="h-11" onClick={reload}>
              Review again
            </Button>
          ) : skip ? (
            <Button className="h-11" disabled={saving} onClick={() => void save()}>
              {saving ? 'Skipping…' : 'Skip this batch'}
            </Button>
          ) : preview?.candidates.length ? (
            <Button className="h-11" disabled={!ids.length || saving} onClick={() => void save()}>
              {saving ? 'Saving…' : 'Save ' + memories(ids.length)}
            </Button>
          ) : null}
        </div>
      </div>
    </Panel>
  )
}
