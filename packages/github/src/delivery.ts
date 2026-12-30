import { z } from 'zod'
import { date, id, sha, since, user, type Poll } from './activity.ts'
import { GitHubError } from './client.ts'

const run = z.object({
  id,
  actor: user,
  triggering_actor: user,
  name: z.string().nullish(),
  path: z.string(),
  head_sha: sha,
  head_branch: z.string().nullable(),
  run_attempt: id,
  status: z.string(),
  conclusion: z.string().nullable(),
  updated_at: date,
  created_at: date,
})
const deployment = z.object({
  id,
  creator: user,
  created_at: date,
  updated_at: date,
  environment: z.string(),
  ref: z.string(),
  sha,
})
const status = z.object({
  id,
  creator: user,
  created_at: date,
  state: z.string(),
  description: z.string().nullish(),
})

// Creation-ordered lists can push a running job or pending deployment off
// the first page. Recheck those IDs explicitly until they reach a final state.
export const workflows: Poll = async (api, previous, emit) => {
  const waiting = new Set(previous.pending)
  const pending: number[] = []
  function record(row: z.infer<typeof run>) {
    waiting.delete(row.id)
    if (row.status !== 'completed') pending.push(row.id)
    emit({
      kind: 'workflow',
      id: row.id,
      actor: row.triggering_actor ?? row.actor,
      time: row.updated_at,
      text: row.name || row.path,
      details: {
        action: row.conclusion ?? row.status,
        ref: row.head_branch ?? undefined,
        sha: row.head_sha,
        attempt: row.run_attempt,
      },
    })
  }
  let count = 0
  for await (const row of api.list('actions/runs', run, true)) {
    // Include recent reruns of older jobs on the first page.
    if (Date.parse(row.updated_at) >= since(previous) || waiting.has(row.id)) record(row)
    if (++count >= 100 && Date.parse(row.created_at) < since(previous)) break
  }
  for (const runId of waiting) {
    const row = await remaining(api.one('actions/runs/' + runId, run))
    if (row) record(row)
  }
  return { pending }
}

export const deployments: Poll = async (api, previous, emit) => {
  const waiting = new Set(previous.pending)
  const pending: number[] = []
  async function record(row: z.infer<typeof deployment>) {
    waiting.delete(row.id)
    const details = { environment: row.environment, ref: row.ref, sha: row.sha }
    emit({
      kind: 'deployment',
      id: row.id,
      actor: row.creator,
      time: row.created_at,
      text: row.environment,
      details: { ...details, action: 'created' },
    })
    let latest: z.infer<typeof status> | undefined
    for await (const state of api.list('deployments/' + row.id + '/statuses', status)) {
      if (!latest || state.id > latest.id) latest = state
      emit({
        kind: 'deployment',
        id: row.id,
        statusId: state.id,
        actor: state.creator,
        time: state.created_at,
        text: state.description || row.environment,
        details: { ...details, action: state.state },
      })
    }
    if (!latest || !['success', 'failure', 'error', 'inactive'].includes(latest.state))
      pending.push(row.id)
  }
  let count = 0
  for await (const row of api.list('deployments', deployment, true)) {
    if (Date.parse(row.updated_at) >= since(previous) || waiting.has(row.id)) await record(row)
    if (++count >= 100 && Date.parse(row.created_at) < since(previous)) break
  }
  for (const deploymentId of waiting) {
    const row = await remaining(api.one('deployments/' + deploymentId, deployment))
    if (row) await record(row)
  }
  return { pending }
}

// A deleted in-flight job must not indefinitely block every newer job. Only
// treat a missing ID this way after a successful listing of its collection.
async function remaining<T>(request: Promise<T>) {
  try {
    return await request
  } catch (error) {
    if (!(error instanceof GitHubError && error.status === 404)) throw error
  }
}
