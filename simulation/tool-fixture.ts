import { defineTool, type Policy, type RunContext } from '@piteser/core/tools'

export const privateRun: RunContext = {
  runId: 'run-1',
  actorId: 'owner',
  agentId: 'investigator',
  audience: 'private',
}
export const channelRun: RunContext = { ...privateRun, runId: 'run-2', audience: 'channel' }
const repository = {
  connection: { integration: 'github', id: 'sample' },
  id: 'sample/api',
} as const
export const readerPolicy: Policy = {
  principals: [
    { id: 'owner', kind: 'user' },
    { id: 'investigator', kind: 'agent' },
  ],
  roles: [{ id: 'ci-reader', permissions: ['github.runs.read'] }],
  bindings: ['owner', 'investigator'].map((principalId) => ({
    principalId,
    roleId: 'ci-reader',
    resource: repository,
    audiences: ['private'],
  })),
}
export function sampleStatus(observe: (run: number) => void) {
  return defineTool(
    {
      name: 'github_status',
      description: 'Read a sample workflow status.',
      permission: 'github.runs.read',
      resource: repository,
      effect: 'read',
      parameters: {
        type: 'object',
        properties: { run: { type: 'integer', minimum: 1 } },
        required: ['run'],
        additionalProperties: false,
      },
    },
    (input) => {
      if (
        !input ||
        typeof input !== 'object' ||
        Object.keys(input).length !== 1 ||
        !('run' in input) ||
        typeof input.run !== 'number' ||
        !Number.isSafeInteger(input.run) ||
        input.run < 1
      )
        throw new Error('Expected a positive workflow run number.')
      return input.run
    },
    async (run, signal) => {
      signal.throwIfAborted()
      observe(run)
      return { run, status: 'failed' }
    },
  )
}
