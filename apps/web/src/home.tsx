import type { ReactNode } from 'react'
import { Activity, ArrowUpRight, CheckSquare, FolderKanban, Workflow } from 'lucide-react'
import { activeRuns, runLimit } from '@piteser/core'
import { Briefing, type ReviewProps } from './briefing.tsx'
import { SinceYouLeft, type UnreadResult } from './continuity.tsx'
import { Horizon } from './welcome.tsx'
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
  // Keep short queues beside the composer. Longer lists use the whole
  // scrollable area while the composer stays reachable at the bottom.
  const quiet = split || pending + unread + following <= 3
  const intro = split || (quiet && !pending && !unread)
  return (
    <section
      aria-label="Private briefing"
      className="reading-column brief-stage"
      data-quiet={quiet}
    >
      <div className="home-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="home-content">
          {intro && (
            <div className="home-intro">
              <Horizon />
              <h2>What can I take on?</h2>
            </div>
          )}
          {/* Keep an open review alive when its decision moves to Handled. */}
          <Briefing
            {...props}
            mode="home"
            split={!!split}
            showAll={() => navigate('activity')}
            results={
              !split && unread > 0 ? (
                <SinceYouLeft state={props.state} open={resume} limit={5} />
              ) : null
            }
          />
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
          {active > 0 && (
            <button type="button" className="home-running" onClick={() => navigate('timeline')}>
              <Activity /> {active} of {runLimit} runs active <ArrowUpRight />
            </button>
          )}
        </div>
      </div>
      <div className="composer-wrap min-h-0 overflow-y-auto overscroll-contain">{composer}</div>
    </section>
  )
}
