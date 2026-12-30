import type { ProductionRelease, ReleaseProject, ReleaseRef } from '@piteser/core/releases'

type Send = (
  release: ReleaseRef,
  post: string,
) => Promise<'posted' | 'rejected' | 'unknown' | undefined>
export type Target = {
  grantId: string
  project: ReleaseProject
  since: number
  active: () => boolean
  seen: (tag: string, sha: string, id?: number) => boolean
  notice: (message: string) => void
  skip: (release: ReleaseRef) => void
  authorize: () => Promise<Send | undefined>
}

export type ReleaseSource = (
  key: ReleaseProject,
  since: number,
  seen: Target['seen'],
) => Promise<ProductionRelease | undefined>

// One decision path for automatic publication. Neither the provider nor
// the release notes can change the project, grant, or destination.
export async function announceRelease(
  target: Target,
  source: ReleaseSource,
  write: (key: ReleaseProject, body: string) => Promise<string | undefined>,
) {
  const { project, since, active, seen, notice } = target
  if (!active()) return
  const latest = () => source(project, since, seen)
  const release = await latest()
  if (!release || seen(release.tag, release.sha, release.id))
    return notice('No new verified release.')
  if (!active()) return
  const { id, tag, sha, body } = release
  const post = await write(project, body)
  if (!active()) return
  const send = post ? await target.authorize() : undefined
  if ((post && !send) || !active()) return
  // The model and authorization calls can outlast a deployment or a notes edit.
  const current = await latest()
  if (
    !current ||
    current.id !== id ||
    current.tag !== tag ||
    current.sha !== sha ||
    current.body !== body
  )
    return notice('Release changed. Will check again.')
  if (!active()) return
  if (!post) {
    target.skip({ id, tag, sha })
    return notice('No suitable public post for ' + tag + '.')
  }
  const status = await send?.({ id, tag, sha }, post)
  if (status) notice(tag + ' delivery ' + status + '.')
}
