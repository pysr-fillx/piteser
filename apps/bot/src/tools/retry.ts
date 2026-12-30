import { z } from 'zod'
import { retryTarget, type RetryTarget } from '../approvals.ts'
import { runCommand, type Command } from './command.ts'
import { repositoryName } from './github.ts'

const failedRun = z.object({
  repository: z.object({ full_name: repositoryName }),
  id: z.int().positive(),
  run_attempt: z.int().positive(),
  status: z.literal('completed'),
  conclusion: z.literal('failure'),
})

// Only an already claimed approval calls this adapter. GitHub accepts a run ID
// but no attempt precondition, so re-read it immediately before a single POST.
export async function retryFailed(
  target: RetryTarget,
  signal: AbortSignal,
  run: Command = runCommand,
): Promise<void> {
  signal.throwIfAborted()
  const { repo, runId, attempt } = retryTarget.parse(target)
  const endpoint = 'repos/' + repo.toLowerCase() + '/actions/runs/' + runId
  const flags = ['--hostname', 'github.com', '--method']
  const snapshot = failedRun.safeParse(await run('gh', ['api', endpoint, ...flags, 'GET'], signal))
  if (
    !snapshot.success ||
    snapshot.data.id !== runId ||
    snapshot.data.run_attempt !== attempt ||
    snapshot.data.repository.full_name.toLowerCase() !== repo.toLowerCase()
  )
    throw new Error('The failed run no longer matches this approval.')
  signal.throwIfAborted()
  await run('gh', ['api', endpoint + '/rerun-failed-jobs', ...flags, 'POST'], signal)
}
