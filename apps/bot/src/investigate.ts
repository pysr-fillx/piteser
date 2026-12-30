import { ToolAudit } from '@piteser/core/audit'
import { createAuthorizer } from '@piteser/core/authorization'
import { createExecutor } from '@piteser/core/executor'
import { runAgent, type AgentModel } from '@piteser/core/runner'
import type { Policy, RunContext, Tool } from '@piteser/core/tools'

// Only the host constructs this object. Do not deserialize caller identity,
// credentials, output audience or tool definitions from an agent request.
export type Investigation = {
  directory: string
  model: AgentModel
  policy: Policy
  tools: readonly Tool[]
}

export async function investigate(
  { directory, model, tools, policy }: Investigation,
  context: RunContext,
  prompt: string,
  signal: AbortSignal,
) {
  const audit = new ToolAudit(directory)
  try {
    const session = createExecutor(
      tools.filter((tool) => tool.definition.effect === 'read'),
      createAuthorizer(policy),
      audit,
    ).forRun(context)
    if (!session.tools.length) throw new Error('No authorized tools for this investigation.')
    return await runAgent({ ...session, model, prompt, signal })
  } finally {
    audit.close()
  }
}
