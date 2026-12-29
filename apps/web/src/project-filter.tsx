import {
  projectKey,
  projectNames,
  specialistProject,
  type DiscussionSummary,
  type ProjectKey,
  type Workspace,
} from '@piteser/core'
import { FolderKanban } from 'lucide-react'

export function discussionProject(post: DiscussionSummary) {
  return post.project ?? post.assignment?.project
}

// Group legacy work only by server identities or a real Board link. Free text,
// agent names and the search query never classify a private record. This view
// is for navigation only. A project chat uses explicit scope on the server.
export function projectWork(state: Workspace, project: ProjectKey): Workspace {
  const belongs = (item: { project?: ProjectKey | undefined; botId?: string | undefined }) =>
    (item.project ?? specialistProject(item.botId ?? '')) === project
  const threads = state.threads.filter((room) => room.source === 'web' && belongs(room))
  const tasks = state.tasks.filter(belongs)
  const discussions = state.discussions.filter((post) => discussionProject(post) === project)
  const posts = new Set(discussions.map((post) => post.id))
  const rooms = new Set(threads.map((room) => room.id))
  const taskIds = new Set(tasks.map((task) => task.id))
  return {
    ...state,
    threads,
    tasks,
    discussions,
    approvals: state.approvals.filter((item) =>
      item.project
        ? item.project === project
        : !!(
            (item.threadId && rooms.has(item.threadId)) ||
            (item.taskId && taskIds.has(item.taskId))
          ),
    ),
    slackRequests: (state.slackRequests ?? []).filter((item) => posts.has('brief-' + item.id)),
    workflows: state.workflows?.filter((job) => job.project === project) ?? [],
    schedules: state.schedules?.filter((schedule) => schedule.project === project) ?? [],
    questions: state.questions?.filter((q) => q.workflow.project === project) ?? [],
    memoryConflicts: [],
    unread:
      state.unread?.filter((result) =>
        result.kind === 'thread' ? rooms.has(result.id) : posts.has(result.id),
      ) ?? [],
  }
}

export function ProjectFilter({
  value,
  change,
  label,
}: {
  value: ProjectKey | undefined
  change: (value?: ProjectKey) => void
  label: string
}) {
  return (
    <label className="project-filter">
      <FolderKanban aria-hidden />
      <select
        aria-label={label}
        value={value ?? ''}
        onChange={(e) => change(projectKey.safeParse(e.target.value).data)}
      >
        <option value="">All projects</option>
        {projectKey.options.map((id) => (
          <option key={id} value={id}>
            {projectNames[id]}
          </option>
        ))}
      </select>
    </label>
  )
}
