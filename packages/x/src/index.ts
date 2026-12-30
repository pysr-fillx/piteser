import { createHash } from 'node:crypto'
import type { ReleaseProject, ReleaseRef } from '@piteser/core/releases'
import { matchesAccount } from './accounts.ts'
import { AuthorizationError, xClient } from './client.ts'
import type { XStore } from './store.ts'

export { accounts, matchesAccount } from './accounts.ts'
export { connectX } from './login.ts'
export { openXStore, WrongAccountError } from './store.ts'

export async function validPost(post: string) {
  const { default: twitter } = await import('twitter-text')
  return twitter.parseTweet(post).valid && !twitter.extractUrls(post).length
}

// Keep OAuth credentials inside this adapter. Authorizing one grant produces
// a sender bound to that exact account, even if the owner reconnects later.
export function xTarget(
  store: XStore,
  project: ReleaseProject,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
) {
  const grant = store.account(project)
  if (!grant) return
  const { grantId, since } = grant
  if (!matchesAccount(project, grant.username)) {
    store.pause(grantId)
    return
  }
  const active = () => !signal.aborted && store.account(project)?.grantId === grantId
  return {
    project,
    grantId,
    since,
    active,
    notice: (message: string) => store.notice(grantId, message),
    seen: (tag: string, sha: string, id?: number) => store.seen(project, tag, sha, id),
    skip: (release: ReleaseRef) => store.claim(grant, release, undefined),
    async authorize() {
      if (!active()) return
      const client = xClient(signal, transport)
      try {
        const token = await client.exchange(grant.clientId, {
          grant_type: 'refresh_token',
          refresh_token: grant.refresh,
        })
        if (!store.rotate(grant, token.refresh_token ?? grant.refresh)) return
        const user = await client.user(token.access_token)
        if (user.id !== grant.id || !matchesAccount(project, user.username)) {
          store.pause(grantId)
          return
        }
        return async (release: ReleaseRef, post: string) => {
          if (signal.aborted || !store.claim(grant, release, post)) return
          const key = createHash('sha256')
            .update(project + '/' + release.sha)
            .digest('hex')
          const result = await client.post(token.access_token, key, post)
          store.finish(project, release.tag, result)
          return result.status
        }
      } catch (error) {
        if (!(error instanceof AuthorizationError)) throw error
        store.pause(grantId)
      }
    },
  }
}
