import { AlarmClock, Clock3, History, Layers } from 'lucide-react'
import type { Snapshot } from '../../contract.ts'

export const timerViews = {
  all: { label: 'All timers', icon: Layers },
  scheduled: { label: 'Scheduled', icon: Clock3 },
  completed: { label: 'Completed', icon: History },
} as const

export type TimerSelection = { view: keyof typeof timerViews; id?: string }

export function TimerSidebar({
  timers,
  selected,
  onChoose,
}: {
  timers: Snapshot['timers'] | undefined
  selected: TimerSelection
  onChoose: (selection: TimerSelection) => void
}) {
  return (
    <aside className="source-sidebar" aria-label="Timer list">
      <h2>Timers</h2>
      {(Object.keys(timerViews) as Array<keyof typeof timerViews>).map((view) => {
        const { label, icon: Icon } = timerViews[view]
        return (
          <button
            key={view}
            className="room"
            aria-current={!selected.id && selected.view === view ? 'true' : undefined}
            onClick={() => onChoose({ view })}
          >
            <span className="room-icon">
              <Icon size={16} />
            </span>
            <span className="room-title room-body">
              <strong>{label}</strong>
              {view === 'scheduled' && timers && (
                <span className="timer-count">{timers.length}</span>
              )}
            </span>
          </button>
        )
      })}
      {timers && timers.length > 0 && (
        <section aria-label="Up next">
          <h3>Up next</h3>
          {timers.map((timer) => {
            const due = new Date(timer.dueAt)
            return (
              <button
                key={timer.id}
                className="room"
                aria-current={selected.id === timer.id ? 'true' : undefined}
                onClick={() => onChoose({ view: 'scheduled', id: timer.id })}
              >
                <span className="room-icon">
                  <AlarmClock size={16} />
                </span>
                <span className="room-body">
                  <span className="room-title">
                    <strong>{timer.text}</strong>
                  </span>
                  <time className="room-preview" dateTime={due.toISOString()}>
                    {due.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                  </time>
                </span>
              </button>
            )
          })}
        </section>
      )}
    </aside>
  )
}
