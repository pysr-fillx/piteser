import { useEffect, useState, type ReactNode } from 'react'
import {
  Activity,
  ArrowUpRight,
  CalendarDays,
  CheckSquare,
  FolderKanban,
  Workflow,
} from 'lucide-react'
import { activeRuns, runLimit } from '@piteser/core'
import { Briefing, type ReviewProps } from './briefing.tsx'
import { SinceYouLeft, type UnreadResult } from './continuity.tsx'
import { Landscape } from './landscape.tsx'
import type { Section } from './sidebar.tsx'
import type { Tool } from './tools.tsx'

type Props = ReviewProps & {
  composer: ReactNode
  split?: boolean
  open: (tool: Tool) => void
  navigate: (section: Section) => void
  following: number
  pending: number
  unread: number
  resume: (result: UnreadResult) => void
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
})

function Today() {
  const [today, setToday] = useState(() => new Date())
  useEffect(() => {
    const next = new Date()
    next.setHours(24, 0, 0, 0)
    const refresh = () => setToday(new Date())
    const timer = setTimeout(refresh, next.getTime() - Date.now())
    window.addEventListener('pageshow', refresh)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('pageshow', refresh)
    }
  }, [today])
  return (
    <time dateTime={today.toISOString()}>
      <CalendarDays aria-hidden />
      {dateFormat.format(today)}
    </time>
  )
}

export function Home({
  composer,
  split,
  open,
  navigate,
  following,
  pending,
  unread,
  resume,
  ...props
}: Props) {
  const active = activeRuns(props.state)
  const quiet = split || pending + unread + following === 0
  return (
    <section
      aria-label="Private briefing"
      className="reading-column brief-stage"
      data-quiet={quiet}
    >
      <div className="home-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="home-content">
          <header className="home-intro">
            <Landscape />
            <Today />
            <h2>{quiet ? 'What can I take on?' : 'Your briefing'}</h2>
            {active > 0 && (
              <button type="button" className="home-running" onClick={() => navigate('timeline')}>
                <Activity /> {active} of {runLimit} runs active <ArrowUpRight />
              </button>
            )}
          </header>
          {/* Keep an open review mounted even when the last decision moves to Handled. */}
          <div className="home-queues">
            <Briefing
              {...props}
              mode="home"
              split={!!split}
              showAll={() => navigate('activity')}
              results={
                !split && unread > 0 ? (
                  <SinceYouLeft state={props.state} open={resume} limit={3} />
                ) : null
              }
            />
          </div>
          {quiet && (
            <div className="home-actions" aria-label="Start work" role="group">
              <button type="button" onClick={() => navigate('projects')}>
                <FolderKanban /> Open a project
              </button>
              <button type="button" onClick={() => navigate('workflows')}>
                <Workflow /> Run a workflow
              </button>
              <button type="button" onClick={() => open('tasks')}>
                <CheckSquare /> Manage tasks
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="composer-wrap min-h-0 overflow-y-auto overscroll-contain">{composer}</div>
    </section>
  )
}
