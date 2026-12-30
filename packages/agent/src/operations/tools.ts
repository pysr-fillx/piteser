import { botLabel, type Bot, type Workspace } from '@piteser/core'
import { toolAccess } from '@piteser/core/operations/access'
import {
  checkId,
  type CheckId,
  type Tool,
  type ToolsResult,
  type toolsQuery,
} from '@piteser/core/operations/tools'
import type { z } from 'zod'
import type { Agent } from '../index.ts'
import { AgentError } from '../store.ts'
import { toolActivity } from './tools/activity.ts'
import { checkNow, latestChecks, type CheckRecord, type ToolProbes } from './tools/probes.ts'

export { checkFailure, lookupProbes, type CheckRecord, type ToolProbes } from './tools/probes.ts'

function enabled(agent: Agent, id: CheckId) {
  if (id === 'slack' || id === 'telegram') return agent.channels[id]
  if (id === 'codeo') return agent.models.providers().some((p) => p.id === id && p.available)
  return agent.services.connections.some((c) => c.id === id && c.available)
}

function category(id: string): Tool['category'] {
  if (id === 'slack' || id === 'telegram') return 'channel'
  if (id === 'github' || id === 'notion' || id === 'gmail') return 'search'
  if (['aws', 'git', 'patch', 'cashmine-github', 'cashmine-cup'].includes(id)) return 'project'
  return 'workspace'
}

function identity(bot: Bot) {
  return { id: bot.id, name: botLabel(bot) }
}

function inventory(state: Workspace): Tool[] {
  const tools: Tool[] = toolAccess(state).map(({ id, label, mode, agents, detail }) => ({
    id,
    label,
    mode,
    detail,
    category: category(id),
    agents: agents.map(identity),
    available: agents.length > 0,
  }))
  for (const provider of state.providers) {
    const agents = state.bots.filter(
      (bot) => bot.provider === provider.id && provider.models.includes(bot.model),
    )
    tools.push({
      id: provider.id,
      label: provider.label,
      category: 'provider',
      available: provider.available,
      agents: agents.map(identity),
      mode: provider.id === 'codeo' ? 'Model API' : 'Local client',
      detail: provider.available
        ? provider.models.length +
          (provider.models.length === 1 ? ' model listed.' : ' models listed.') +
          ' Agents below have a matching default model. Use recent calls to check actual execution.'
        : 'This model provider is disabled. Matching agent defaults cannot run on it.',
    })
  }
  return tools
}

export async function readTools(
  agent: Agent,
  input: z.infer<typeof toolsQuery>,
  probes: ToolProbes = {},
  observe?: (record: CheckRecord) => void,
): Promise<ToolsResult> {
  if (input.check) {
    const selected = probes[input.check]
    if (!selected || !enabled(agent, input.check) || agent.shutdown.signal.aborted)
      throw new AgentError('This check is unavailable.', 409)
    await checkNow(agent, input.check, selected, observe)
  }

  const state = agent.snapshot()
  const activity = toolActivity(agent, state)
  const tools = inventory(state)
  for (const tool of tools) {
    const key = checkId.safeParse(tool.id)
    if (key.success && tool.available) {
      const probe = probes[key.data]
      if (probe) tool.check = latestChecks(agent, key.data, probe)
    }
    const summary = activity.get(tool.id)
    if (summary) tool.activity = summary
  }
  return { observedAt: Date.now(), tools }
}
