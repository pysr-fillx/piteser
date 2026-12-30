import { setTimeout as delay } from 'node:timers/promises'
import { announcementWorker, writePost, type ReleaseSource } from '@piteser/agent/announcements'
import { github, verifiedRelease } from '@piteser/agent/releases'
import type { Store } from '@piteser/agent'
import type { ReleaseProject } from '@piteser/core/releases'
import type { createModels } from '@piteser/models'
import { openXStore, validPost, xTarget } from '@piteser/x'

export type WritingModels = Pick<ReturnType<typeof createModels>, 'providers' | 'releaseCopy'>

export function source(env: NodeJS.ProcessEnv, signal: AbortSignal): ReleaseSource {
  return (key, since, seen) => {
    const access = {
      token: env['PITESER_X_' + key.toUpperCase() + '_GITHUB_TOKEN'],
      binary: env.PITESER_X_GH_BIN,
    }
    return verifiedRelease(key, github(key, access, signal), since, seen)
  }
}

export function writer(models: WritingModels, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const provider = models
    .providers()
    .find((p) => p.id === (env.PITESER_X_PROVIDER || 'cod') && p.available)
  if (!provider) throw new Error('Announcement model unavailable')
  const selection = { provider: provider.id, model: provider.defaultModel }
  return (key: ReleaseProject, body: string) =>
    writePost(
      key,
      body,
      (input, deadline) => models.releaseCopy(selection, input, deadline),
      validPost,
      signal,
    )
}

export async function monitorReleases(
  directory: string,
  models: WritingModels,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  journal: Store,
) {
  if (env.PITESER_X_ANNOUNCEMENTS !== '1') return
  const poll = announcementWorker(
    journal,
    source(env, signal),
    (key, body) => writer(models, env, signal)(key, body),
    signal,
  )
  while (!signal.aborted) {
    const store = openXStore(directory)
    if (store) {
      try {
        await poll({
          target: (key) => xTarget(store, key, signal),
          receiptsAfter: store.receiptsAfter,
        })
      } finally {
        store.close()
      }
    }
    await delay(120000, undefined, { signal, ref: false }).catch(() => {})
  }
}
