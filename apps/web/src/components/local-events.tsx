import { useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Clock3, CornerDownLeft, Timer, X } from 'lucide-react'
import { submission, type Snapshot } from '../../contract.ts'
import { writeEvent } from '../data.ts'
import type { TimerSelection } from './timer-sidebar.tsx'
import { Button } from './ui/button.tsx'
import { Choice } from './ui/controls.tsx'

const units = [
  { value: '1', label: 'Seconds' },
  { value: '60', label: 'Minutes' },
  { value: '3600', label: 'Hours' },
] as const

export function LocalEvents({
  source,
  timers,
  view,
  focused,
  onSaved,
}: {
  source: 'manual' | 'timer'
  timers: Snapshot['timers'] | undefined
  view: TimerSelection['view']
  focused: Snapshot['timers'][number] | undefined
  onSaved: (submitted: boolean) => void
}) {
  const [text, setText] = useState('')
  const [duration, setDuration] = useState('5')
  const [unit, setUnit] = useState('60')
  const [status, setStatus] = useState('')
  // Retain the submission ID across retries after a lost response.
  const pending = useRef<{ key: string; id: string } | null>(null)
  const timer = source === 'timer'
  const save = useMutation({
    mutationFn: writeEvent,
    retry: false,
    onSuccess: (_, action) => {
      const cancelled = 'cancel' in action
      if (!cancelled) {
        pending.current = null
        setText('')
      }
      setStatus(cancelled ? 'Timer cancelled.' : timer ? 'Timer scheduled.' : 'Event saved.')
      onSaved(!cancelled)
    },
  })
  const seconds = Number(duration) * Number(unit)
  const valid =
    text.trim() &&
    (!timer || (Number.isInteger(Number(duration)) && seconds > 0 && seconds <= 365 * 86400))
  function submit() {
    if (!valid || save.isPending) return
    const key = JSON.stringify([text, seconds])
    if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() }
    const id = pending.current.id
    const action = submission.parse(
      timer ? { source, text, id, delaySeconds: seconds } : { source, text, id },
    )
    setStatus('')
    save.mutate(action)
  }

  // Keep the draft and its submission ID when browsing the schedule or history.
  if (view === 'completed') return null
  return (
    <div className="local-events">
      {focused ? (
        <div className="timer-detail">
          <div className="flex items-center gap-2 text-xs text-muted">
            <Clock3 size={15} />
            <time dateTime={new Date(focused.dueAt).toISOString()}>
              {new Date(focused.dueAt).toLocaleString(undefined, {
                dateStyle: 'full',
                timeStyle: 'medium',
              })}
            </time>
          </div>
          <div className="whitespace-pre-wrap wrap-anywhere">{focused.text}</div>
          <Button
            size="small"
            disabled={save.isPending}
            onClick={() => save.mutate({ cancel: focused.id })}
          >
            <X size={14} />
            Cancel timer
          </Button>
        </div>
      ) : (
        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <textarea
            aria-label={timer ? 'Timer event text' : 'Manual event text'}
            rows={2}
            maxLength={4000}
            placeholder={timer ? 'Event to record when the timer ends…' : 'Type an event…'}
            value={text}
            readOnly={save.isPending}
            onChange={(event) => {
              setText(event.target.value)
              setStatus('')
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                event.currentTarget.form?.requestSubmit()
              }
            }}
          />
          <div className="composer-tools">
            {timer ? (
              <div className="delay">
                <label htmlFor="delay">After</label>
                <input
                  type="number"
                  id="delay"
                  aria-label="Timer duration"
                  min={1}
                  step={1}
                  max={(365 * 86400) / Number(unit)}
                  required
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                />
                <Choice label="Duration unit" value={unit} choices={units} onChange={setUnit} />
              </div>
            ) : (
              <span>Shift + Enter for a new line</span>
            )}
            <Button type="submit" variant="solid" size="small" disabled={!valid || save.isPending}>
              {timer ? <Timer size={14} /> : <CornerDownLeft size={14} />}
              {timer ? 'Start timer' : 'Submit event'}
            </Button>
          </div>
        </form>
      )}
      {save.isError ? (
        <p role="alert">Couldn’t save that change. Please try again.</p>
      ) : (
        <p role="status">{!focused && status}</p>
      )}
      {view === 'scheduled' && timers?.length === 0 && (
        <div className="empty-list">
          <Clock3 size={24} />
          <strong>No scheduled timers</strong>
        </div>
      )}
      {!focused && timers && timers.length > 0 && (
        <ul className="scheduled" aria-label="Pending timers">
          {timers.map((item) => (
            <li key={item.id}>
              <Clock3 size={15} />
              <span>{item.text}</span>
              <time dateTime={new Date(item.dueAt).toISOString()}>
                {new Date(item.dueAt).toLocaleString()}
              </time>
              <Button
                variant="ghost"
                size="icon"
                aria-label={'Cancel timer: ' + item.text}
                title="Cancel timer"
                disabled={save.isPending}
                onClick={() => save.mutate({ cancel: item.id })}
              >
                <X size={15} />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
