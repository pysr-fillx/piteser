import { Link } from '@tanstack/react-router'
import { ChevronRight, ListChecks, MessagesSquare, ShieldCheck } from 'lucide-react'
import { workAgents } from '@piteser/core/participation'
import type { WorkDirectory } from '../../work-contract.ts'
import { actions } from './agents.tsx'
import { stamp } from './parts.tsx'

type Profile = WorkDirectory['agents'][number]
type Props = { profile: Profile; directory: WorkDirectory }

export function workScope({ assignments }: Profile, projects: string[]) {
  if (!assignments.length) return 'Unassigned'
  const count = assignments.reduce((n, a) => n + (a.project ? 1 : projects.length), 0)
  if (!count) return 'Default team'
  return count === 1 ? '1 project' : count + ' projects'
}

export function WorkProfile({ profile, directory }: Props) {
  const { id, assignments, recent } = profile
  return (
    <section className="agent-work" aria-label="Work role">
      <h3>Work role</h3>
      <p>{workAgents[id].instructions}</p>
      <h3>Projects and decision models</h3>
      {!assignments.length && <p>This role has no project or model assigned.</p>}
      <dl>
        {assignments.map(({ project, focus, model, local }) => (
          <div key={project}>
            <dt>
              {project ?? 'Default team'}
              <small>
                {focus ?? (directory.defaultProjects.join(', ') || 'Work without a project team')}
              </small>
            </dt>
            <dd>
              {model}
              <small>{local ? 'Local rules' : 'Chat model'}</small>
            </dd>
          </div>
        ))}
      </dl>
      <h3>Recent work</h3>
      {!recent.length && <p>No decisions recorded for the current teams.</p>}
      {recent.map(({ workId, title, project, at, action }) => (
        <Link key={workId} to="/work" search={{ id: workId, section: 'agents' }}>
          <span>
            {title}
            <small>
              W-{workId} · {project && project + ' · '}
              <time>{stamp(at)}</time>
            </small>
          </span>
          <span className="agent-state" data-state={actions[action]}>
            {actions[action]}
          </span>
          <ChevronRight size={14} />
        </Link>
      ))}
    </section>
  )
}

export function WorkPermissions({ profile, directory }: Props) {
  const assigned = !!profile.assignments.length
  const discuss = directory.discussionEnabled && profile.assignments.some((a) => !a.local)
  return (
    <section className="agent-permissions" aria-label="Work permissions">
      <h3>Work permissions</h3>
      <p>
        <ListChecks size={16} />
        {assigned ? 'Can join, watch or pass on work for its teams.' : 'No team membership.'}
      </p>
      <p>
        <MessagesSquare size={16} />
        {discuss
          ? 'Can contribute to discussions after joining with a chat model.'
          : 'Agent discussion is off for this role.'}
      </p>
      <p>
        <ShieldCheck size={16} />
        Work reviews have no tool access. Runs require separate authorization.
      </p>
    </section>
  )
}
