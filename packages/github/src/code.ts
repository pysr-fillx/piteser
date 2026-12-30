import { z } from 'zod'
import { date, id, iso, reference, sha, since, user, type Poll } from './activity.ts'

const commit = z.object({
  sha,
  author: user,
  commit: z.object({
    message: z.string(),
    author: z.object({ name: z.string() }).nullish(),
    committer: z.object({ date }).nullish(),
  }),
})
const release = z.object({
  id,
  author: user,
  name: z.string().nullable(),
  tag_name: z.string(),
  draft: z.boolean(),
  body: z.string().nullish(),
  published_at: date.nullable(),
  prerelease: z.boolean(),
})

export const releases: Poll = async (api, previous, emit) => {
  let seen = 0
  for await (const row of api.list('releases', release, true)) {
    seen++
    if (row.draft || !row.published_at) continue
    if (Date.parse(row.published_at) < since(previous)) {
      // Scan at least one page for newly published older drafts. Avoid
      // downloading the entire release archive every 90 seconds.
      if (seen >= 100) break
      continue
    }
    emit({
      kind: 'release',
      id: row.id,
      actor: row.author,
      time: row.published_at,
      text: [row.name || row.tag_name, row.body].filter(Boolean).join('\n\n'),
      details: { action: row.prerelease ? 'prerelease' : 'published', ref: row.tag_name },
    })
  }
}

export function references(kind: 'branch' | 'tag'): Poll {
  return async (api, previous, emit) => {
    const before = new Map(previous.refs?.map((ref) => [ref.name, ref.commit.sha]))
    const refs = []
    for await (const ref of api.list(kind === 'branch' ? 'branches' : 'tags', reference, true))
      refs.push(ref)
    const current = new Map(refs.map((ref) => [ref.name, ref.commit.sha]))
    if (current.size !== refs.length) throw new Error('Refs changed during pagination.')

    function change(name: string, head: string, action: string) {
      emit({
        kind,
        id: name,
        transition: previous.at,
        text: name,
        details: { ref: name, sha: head, action },
      })
    }
    if (previous.refs) {
      for (const [name, old] of before) if (!current.has(name)) change(name, old, 'deleted')
    }
    for (const [name, head] of current) {
      const old = before.get(name)
      if (old === head) continue
      if (previous.refs && !old) change(name, head, 'created')
      if (kind === 'tag') {
        if (old) change(name, head, 'updated')
        continue
      }
      if (!previous.refs && name !== api.repo.default_branch) continue
      // Pin pagination to this sample's SHA. Follow an existing branch back
      // to its previous tip, even when commits predate the push.
      const path = 'commits?sha=' + head
      const record = (row: z.infer<typeof commit>) => {
        const author = row.commit.author?.name
        emit({
          kind: 'commit',
          id: row.sha,
          time: row.commit.committer?.date,
          actor: row.author ?? (author ? { login: author } : null),
          text: row.commit.message,
          details: { action: 'committed', ref: name, sha: row.sha },
        })
      }
      const from = since(previous)
      const older = []
      let found = false
      for await (const row of api.list(old ? path : path + '&since=' + iso(from), commit)) {
        if (row.sha === old) {
          for (const change of older) record(change)
          break
        }
        // A rewritten branch may never reach its old SHA. Only include
        // backdated ancestors when we can confirm the previous tip, and
        // stop after a page of old history rather than importing the repo.
        if (old && row.sha !== head && Date.parse(row.commit.committer?.date ?? '') < from) {
          older.push(row)
          if (older.length >= 100) break
          continue
        }
        if (row.sha === head) found = true
        record(row)
      }
      // A newly observed branch can point at a much older commit.
      if (previous.refs && !found) {
        for await (const row of api.list(path, commit)) {
          if (row.sha !== head) throw new Error('Unexpected GitHub branch head.')
          record(row)
          break
        }
      }
    }
    return { refs }
  }
}
