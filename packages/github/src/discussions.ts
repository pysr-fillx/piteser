import { z } from 'zod'
import { date, id, iso, sha, since, user, type Poll } from './activity.ts'

const issue = z.object({
  id,
  number: id,
  user,
  title: z.string(),
  body: z.string().nullish(),
  created_at: date,
  updated_at: date,
  state: z.enum(['open', 'closed']),
  labels: z.array(z.object({ name: z.string() })),
  assignees: z.array(z.object({ login: z.string() })).nullable(),
  pull_request: z.object({}).optional(),
})
const pull = issue.extend({
  merged_at: date.nullable(),
  draft: z.boolean().optional(),
  head: z.object({ ref: z.string(), sha }),
  base: z.object({ ref: z.string() }),
})
const review = z.object({
  id,
  user,
  body: z.string().nullish(),
  state: z.string().min(1),
  submitted_at: date.nullish(),
  commit_id: sha.nullish(),
})
const comment = z.object({
  id,
  user,
  body: z.string().nullish(),
  updated_at: date,
  issue_url: z.string().optional(),
  pull_request_url: z.string().optional(),
  path: z.string().optional(),
  commit_id: sha.nullish(),
})
const byUpdate = 'sort=updated&direction=desc'
function description(row: z.infer<typeof issue>) {
  return {
    id: row.id,
    actor: row.user,
    time: row.updated_at,
    text: [row.title, row.body].filter(Boolean).join('\n\n'),
    details: {
      number: row.number,
      action:
        row.state === 'closed'
          ? 'closed'
          : row.created_at === row.updated_at
            ? 'opened'
            : 'updated',
      labels: row.labels.map((label) => label.name).sort(),
      assignees: (row.assignees ?? []).map((assignee) => assignee.login).sort(),
    },
  }
}
export const issues: Poll = async (api, previous, emit) => {
  const path = 'issues?state=all&' + byUpdate + '&since=' + iso(since(previous))
  for await (const row of api.list(path, issue)) {
    // The issues collection also returns PRs. Only the pulls collection
    // distinguishes a closed PR from a merge and provides the exact head.
    if (!row.pull_request) emit({ kind: 'issue', ...description(row) })
  }
}

// Keep the actor and change even when a label or assignment is added and
// removed between snapshots. Other events are covered by the object feeds.
const change = z.object({
  id,
  actor: user,
  event: z.string(),
  created_at: date,
  issue: z.object({ number: id, pull_request: z.object({}).optional() }).nullish(),
  label: z.object({ name: z.string() }).nullish(),
  assignee: user,
})
export const changes: Poll = async (api, previous, emit) => {
  for await (const row of api.list('issues/events', change, true)) {
    if (Date.parse(row.created_at) < since(previous)) break
    if (
      !row.issue ||
      !['assigned', 'unassigned', 'labeled', 'unlabeled', 'reopened'].includes(row.event)
    )
      continue
    const kind = row.issue.pull_request ? 'pull_request' : 'issue'
    const label = row.label?.name
    const login = row.assignee?.login
    emit({
      kind,
      id: row.id,
      actor: row.actor,
      time: row.created_at,
      text:
        label ??
        (login ? '@' + login : (kind === 'issue' ? 'Issue' : 'PR') + ' #' + row.issue.number),
      details: {
        number: row.issue.number,
        action: row.event,
        ...(label && { labels: [label] }),
        ...(login && { assignees: [login] }),
      },
    })
  }
}

export const pulls: Poll = async (api, previous, emit) => {
  const from = since(previous)
  for await (const row of api.list('pulls?state=all&' + byUpdate, pull, true)) {
    if (Date.parse(row.updated_at) < from) break
    const item = description(row)
    emit({
      ...item,
      kind: 'pull_request',
      time: row.merged_at ?? row.updated_at,
      details: {
        ...item.details,
        action: row.merged_at
          ? 'merged'
          : row.draft && row.state === 'open'
            ? 'draft'
            : item.details.action,
        ref: row.head.ref,
        sha: row.head.sha,
        base: row.base.ref,
      },
    })
    for await (const entry of api.list('pulls/' + row.number + '/reviews', review)) {
      if (!entry.submitted_at || Date.parse(entry.submitted_at) < from) continue
      emit({
        kind: 'review',
        id: entry.id,
        actor: entry.user,
        time: entry.submitted_at,
        text: entry.body?.trim() || 'Review on PR #' + row.number,
        details: {
          action: entry.state.toLowerCase(),
          number: row.number,
          sha: entry.commit_id ?? undefined,
        },
      })
    }
  }
}

export function comments(inline: boolean): Poll {
  const type = inline ? 'pulls' : 'issues'
  return async (api, previous, emit) => {
    const path = type + '/comments?' + byUpdate + '&since=' + iso(since(previous))
    for await (const row of api.list(path, comment)) {
      // Extract the parent number only. No provider URL is fetched or stored.
      const url = inline ? row.pull_request_url : row.issue_url
      const prefix =
        'https://api.github.com/repos/' + api.repo.full_name.toLowerCase() + '/' + type + '/'
      const suffix = url?.slice(prefix.length)
      if (!url?.toLowerCase().startsWith(prefix) || !suffix || !/^[1-9]\d*$/.test(suffix))
        throw new Error('Unrecognized GitHub comment parent.')
      emit({
        kind: 'comment',
        id: row.id,
        actor: row.user,
        time: row.updated_at,
        text: row.body ?? '',
        details: {
          action: inline ? 'inline' : 'commented',
          number: id.parse(Number(suffix)),
          path: row.path,
          sha: row.commit_id ?? undefined,
        },
      })
    }
  }
}
