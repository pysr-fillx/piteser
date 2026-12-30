import { z, ZodError } from 'zod'
import { AgentError, type Agent } from '@piteser/agent'
import { readAutomations } from '@piteser/agent/operations/automations'
import { automationsQuery, automationsResult } from '@piteser/core/operations/automations'
import { readAgents } from '@piteser/agent/operations/agents'
import { agentsQuery, agentsResult } from '@piteser/core/operations/agents'
import { readActivity } from '@piteser/agent/operations/activity'
import { activityQuery, activityResult } from '@piteser/core/operations/activity'
import { readIntake } from '@piteser/agent/operations/intake'
import { readTools, type ToolProbes } from '@piteser/agent/operations/tools'
import { readWork } from '@piteser/agent/operations/work'
import { intakeQuery, intakeResult } from '@piteser/core/operations/intake'
import { toolsQuery, toolsResult } from '@piteser/core/operations/tools'
import { workQuery, workResult } from '@piteser/core/operations/work'
import { isDomain } from '@piteser/core/operations'
import { healthResult, type MeasuredEndpoint } from '@piteser/core/operations/health'
import { operationsMetrics } from '../operations/metrics.ts'

export type OperationsOptions = {
  simulated?: boolean
  toolProbes?: ToolProbes
  logOperations?: (line: string) => void
}

// An input error is a bad request. An output error is an internal defect,
// and must never serialize a failed result or its validation diagnostics.
function reader<I, O>(
  query: z.ZodType<I>,
  output: z.ZodType<O>,
  run: (input: I) => O | Promise<O>,
) {
  return async (payload: unknown) => {
    const input = query.parse(payload)
    try {
      return output.parse(await run(input))
    } catch (error) {
      if (error instanceof AgentError) throw error
      throw new AgentError('Unable to read this dashboard.', 500)
    }
  }
}

export function createOperations(agent: Agent, options: OperationsOptions) {
  const metrics = operationsMetrics(options.logOperations)
  const routes: Record<MeasuredEndpoint, (payload: unknown) => Promise<unknown>> = {
    automations: reader(automationsQuery, automationsResult, (input) =>
      readAutomations(agent, input),
    ),
    agents: reader(agentsQuery, agentsResult, (input) => readAgents(agent, input)),
    activity: reader(activityQuery, activityResult, (input) => readActivity(agent, input)),
    intake: reader(intakeQuery, intakeResult, (input) => readIntake(agent, input)),
    work: reader(workQuery, workResult, (input) => readWork(agent, input)),
    tools: reader(toolsQuery, toolsResult, (input) =>
      readTools(agent, input, options.toolProbes, metrics.check),
    ),
  }
  return {
    event: metrics.event,
    scheduleUnavailable: metrics.scheduleUnavailable,
    async request(key: string, payload: unknown, active: () => boolean) {
      if (key === 'health') {
        z.strictObject({}).parse(payload)
        return healthResult.parse({
          ...metrics.snapshot(),
          ...(options.simulated ? { simulated: true } : {}),
        })
      }
      if (!isDomain(key)) throw new AgentError('Not found.', 404)
      const route = routes[key]
      const start = performance.now()
      let code = 200
      try {
        const result = await route(payload)
        if (!active()) throw new AgentError('Pair this device again.', 401)
        return result
      } catch (error) {
        code = error instanceof AgentError ? error.status : error instanceof ZodError ? 400 : 500
        throw error
      } finally {
        metrics.record(key, code, performance.now() - start)
      }
    },
  }
}
