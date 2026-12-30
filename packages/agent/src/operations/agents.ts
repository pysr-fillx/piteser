import { botLabel, projectKey, projectMembers, type Bot, type Workspace } from '@piteser/core'
import { toolAccess } from '@piteser/core/operations/access'
import {
  assignmentPageSize,
  type AgentAssignment,
  type AgentProfile,
  type AgentsQuery,
  type AgentsResult,
} from '@piteser/core/operations/agents'
import type { Agent } from '../index.ts'
import { projectWork } from './work.ts'
import { recentCalls } from './agents/history.ts'

const closed = ({ status }: AgentAssignment) => status === 'completed' || status === 'cancelled'
const attention = ({ status }: AgentAssignment) =>
  status === 'blocked' || status === 'failed' || status === 'review'

function profile(state: Workspace, bot: Bot): AgentProfile {
  return {
    id: bot.id,
    name: botLabel(bot),
    position: bot.coordinator ? 'coordinator' : 'specialist',
    projects: projectKey.options.filter((key) => projectMembers(key, [bot], state.projects).length),
    route: {
      provider: bot.provider,
      model: bot.model,
      available: state.providers.some(
        (provider) =>
          provider.id === bot.provider && provider.available && provider.models.includes(bot.model),
      ),
    },
    open: 0,
    active: 0,
    attention: 0,
    closed: 0,
  }
}

export function readAgents(agent: Agent, input: AgentsQuery): AgentsResult {
  const state = agent.snapshot()
  const work = projectWork(agent)
  const people = new Map(state.bots.map((bot) => [bot.id, profile(state, bot)]))
  const assignments = new Map<string, AgentAssignment[]>()
  function remember({ id, name }: Pick<Bot, 'id' | 'name'>) {
    if (!people.has(id))
      people.set(id, {
        id,
        name,
        position: 'former',
        projects: [],
        open: 0,
        active: 0,
        attention: 0,
        closed: 0,
      })
    return people.get(id)!
  }
  for (const item of work) {
    const { kind, id, title, status, source, updatedAt, project } = item
    for (const owner of item.agents) {
      const person = remember(owner)
      const assignment = {
        kind,
        id,
        title,
        status,
        source,
        updatedAt,
        project,
        role: owner.role,
        peers: item.agents.filter((peer) => peer.id !== owner.id),
      }
      const owned = assignments.get(owner.id) ?? []
      owned.push(assignment)
      assignments.set(owner.id, owned)
      if (closed(assignment)) person.closed++
      else person.open++
      if (attention(assignment)) person.attention++
      if (status === 'active') person.active++
    }
  }
  for (const task of state.tasks) {
    for (const prior of task.workHistory ?? []) remember(prior.bot)
  }

  const agents = [...people.values()].sort(
    (a, b) =>
      Number(a.position === 'former') - Number(b.position === 'former') ||
      b.active - a.active ||
      b.attention - a.attention ||
      b.open - a.open,
  )
  const selected = input.id === undefined ? agents[0] : people.get(input.id)
  const summary = { revision: state.revision, observedAt: Date.now(), agents }
  if (!selected) return { ...summary, selected: null }
  const bot = state.bots.find((bot) => bot.id === selected.id)
  const items = (assignments.get(selected.id) ?? []).filter((assignment) => {
    if (input.scope === 'closed') return closed(assignment)
    if (input.scope === 'attention') return attention(assignment)
    return !closed(assignment)
  })
  const offset = input.offset ?? 0
  return {
    ...summary,
    selected: {
      id: selected.id,
      responsibility: bot?.role,
      tools: bot
        ? toolAccess(state)
            .filter((tool) => tool.agents.some((person) => person.id === bot.id))
            .map(({ id, label, mode }) => ({ id, label, mode }))
        : [],
      assignments: items.slice(offset, offset + assignmentPageSize),
      matching: items.length,
      calls: recentCalls(agent.store, selected.id, work, state.tasks),
    },
  }
}
