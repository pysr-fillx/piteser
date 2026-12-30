import {
  CheckCheck,
  CircleDot,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  MessageSquare,
  Package,
  Rocket,
  Tag,
  Workflow,
} from 'lucide-react'
import { githubKind, repositoryName, type GitHubKind } from '@piteser/core/github'
import type { Receipt } from '../../contract.ts'

const types = {
  pull_request: { label: 'Pull requests', name: 'PR', icon: GitPullRequest },
  issue: { label: 'Issues', name: 'Issue', icon: CircleDot },
  review: { label: 'Reviews', name: 'Review', icon: CheckCheck },
  comment: { label: 'Comments', name: 'Comment', icon: MessageSquare },
  commit: { label: 'Commits', name: 'Commit', icon: GitCommitHorizontal },
  workflow: { label: 'CI/CD runs', name: 'Workflow', icon: Workflow },
  deployment: { label: 'Deployments', name: 'Deployment', icon: Rocket },
  release: { label: 'Releases', name: 'Release', icon: Package },
  branch: { label: 'Branches', name: 'Branch', icon: GitBranch },
  tag: { label: 'Tags', name: 'Tag', icon: Tag },
} as const

export const githubFilters = githubKind.options.map((value) => ({
  value,
  label: types[value].label,
}))

function subject(row: Receipt) {
  const name = types[row.kind as GitHubKind].name
  return row.github?.number ? name + ' #' + row.github.number : name
}

function action(row: Receipt) {
  return row.github?.action.replaceAll('_', ' ') ?? ''
}

export function githubSummary(row: Receipt) {
  return [row.channelId, subject(row), action(row), row.text.split('\n', 1)[0]]
    .filter(Boolean)
    .join(' · ')
}

export function describeGitHub(row: Receipt) {
  const details = row.github
  const ref = details?.ref && row.text !== details.ref ? details.ref : null
  return {
    icon: types[row.kind as GitHubKind].icon,
    title: row.text.split('\n', 1)[0] || subject(row),
    action: details?.action,
    badge: action(row),
    context: [subject(row), row.channelId, row.senderId, ref, details?.sha?.slice(0, 7)],
  }
}

function link(row: Receipt) {
  const { number, sha, ref } = row.github ?? {}
  if (!repositoryName.safeParse(row.channelId).success) return
  const repo = 'https://github.com/' + row.channelId
  if (number) {
    const inline = row.github?.action === 'inline'
    const path =
      row.kind === 'pull_request' || row.kind === 'review' || inline ? '/pull/' : '/issues/'
    const anchor =
      row.kind === 'review'
        ? '#pullrequestreview-'
        : inline
          ? '#discussion_r'
          : row.kind === 'comment'
            ? '#issuecomment-'
            : ''
    return repo + path + number + (anchor ? anchor + encodeURIComponent(row.messageId) : '')
  }
  if (row.kind === 'workflow') return repo + '/actions/runs/' + encodeURIComponent(row.messageId)
  if (row.kind === 'release' && ref) return repo + '/releases/tag/' + encodeURIComponent(ref)
  if (sha) return repo + '/commit/' + sha
}

export function GitHubDetails({ row, sample }: { row: Receipt; sample: boolean }) {
  const data = row.github
  if (!data) return null
  const href = sample ? undefined : link(row)
  const fields = [
    ['Activity', subject(row)],
    ['Status', action(row)],
    ['Repository', row.channelId],
    ['Environment', data.environment],
    ['Ref', data.ref],
    ['Base', data.base],
    ['Commit', data.sha],
    ['File', data.path],
    ['Attempt', data.attempt],
    ['Labels', data.labels?.join(', ')],
    ['Assignees', data.assignees?.join(', ')],
  ] as const
  return (
    <>
      <h3>GitHub</h3>
      <dl>
        {fields.map(([label, value]) =>
          value ? (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ) : null,
        )}
      </dl>
      {href && (
        <a
          className="inline-flex items-center gap-1 text-sm text-accent hover:underline"
          href={href}
          rel="noreferrer"
          target="_blank"
        >
          {data.number || row.kind === 'workflow' || row.kind === 'release'
            ? 'Open on GitHub'
            : 'View commit on GitHub'}
          <ExternalLink size={13} />
        </a>
      )}
    </>
  )
}
