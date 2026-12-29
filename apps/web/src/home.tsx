import type { ReactNode } from 'react'
import { Activity, ArrowUpRight, CheckSquare, FolderKanban, Inbox, Workflow } from 'lucide-react'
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
  decisions: number
  pending: number
  unread: number
  resume: (result: UnreadResult) => void
}

export function Home({
  composer,
  split,
  open,
  navigate,
  decisions,
  pending,
  unread,
  resume,
  ...props
}: Props) {
  const active = activeRuns(props.state)
  const attention = !split && (decisions > 0 || pending > 0 || unread > 0)
  const showCard = !split && decisions > 0
  return (
    <section
      aria-label="Private briefing"
      className="reading-column brief-stage"
      data-quiet={!attention}
    >
      <div className="home-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="home-content">
          {!showCard && (
            <div className="home-intro">
              <Horizon />
              <h2>{attention ? 'Welcome back' : 'What can I take on?'}</h2>
            </div>
          )}
          {/* Keep an open review alive when its decision moves to Handled. */}
          <Briefing {...props} mode="home" split={!!split} showAll={() => navigate('activity')} />
          {attention && pending > 0 && !showCard && (
            <div className="home-resume">
              <button type="button" onClick={() => navigate('activity')}>
                <Inbox /> {pending === 1 ? '1 decision needs you' : pending + ' decisions need you'}{' '}
                <ArrowUpRight />
              </button>
            </div>
          )}
          {!split && unread > 0 && (
            <div className="home-results">
              <SinceYouLeft state={props.state} open={resume} />
            </div>
          )}
          {!showCard && (!unread || split) && (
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
