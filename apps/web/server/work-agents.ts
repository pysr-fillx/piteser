import type { DatabaseSync } from 'node:sqlite'
import {
  agentsForProject,
  projectKey,
  projectName,
  workAgentId,
  type DecisionModels,
  type ProjectAgent,
} from '@piteser/core/participation'
import { recentDecision, type WorkDirectory } from '../work-contract.ts'
import { hasTable } from './read.ts'

export function assignment({ project, focus, model, decisionModel }: ProjectAgent) {
  return { project, focus: focus ?? null, model: model ?? decisionModel!.name, local: !model }
}

// Resolve the same teams as the Work inspector, including configured projects
// with no items yet. Only return display fields, never the provider settings.
export function readWorkDirectory(
  db: DatabaseSync | undefined,
  models: DecisionModels,
  discussionEnabled: boolean,
  sample: boolean,
): WorkDirectory {
  const agents: WorkDirectory['agents'] = workAgentId.options.map((id) => ({
    id,
    assignments: [],
    recent: [],
  }))
  const profiles = new Map(agents.map((a) => [a.id, a]))
  const teams = new Map<string, ProjectAgent[]>()
  for (const project of [...(models.projects ?? []).map((team) => team.project), undefined]) {
    const team = agentsForProject(project, models)
    teams.set(projectKey(project), team)
    for (const agent of team) profiles.get(agent.id)!.assignments.push(assignment(agent))
  }

  const defaultProjects: string[] = []
  if (db) {
    const projects = db.prepare(
      "SELECT DISTINCT definition->>'project' AS project FROM work ORDER BY project COLLATE NOCASE",
    )
    for (const { project } of projects.iterate()) {
      if (typeof project !== 'string' || teams.has(projectKey(project))) continue
      defaultProjects.push(projectName(project))
      teams.set(projectKey(project), agentsForProject(project, models))
    }
  }

  if (db && hasTable(db, 'agent_decisions')) {
    // One latest decision per item and identity. A transfer or team edit can
    // leave history for a role that no longer belongs to this Work item.
    const recent = db.prepare(`
      WITH latest AS (SELECT max(id) AS id FROM agent_decisions GROUP BY workId,agentId)
      SELECT d.agentId,d.workId,d.at,d.action,w.definition->>'title' AS title,
             w.definition->>'project' AS project
      FROM latest JOIN agent_decisions d ON d.id=latest.id JOIN work w ON w.id=d.workId
      ORDER BY d.at DESC,d.id DESC`)
    for (const row of recent.iterate()) {
      const key = projectKey(typeof row.project === 'string' ? row.project : undefined)
      const role = teams.get(key)?.find((agent) => agent.key === row.agentId)
      if (!role) continue
      const profile = profiles.get(role.id)!
      if (profile.recent.length < 5) profile.recent.push(recentDecision.parse(row))
    }
  }
  return { sample, discussionEnabled, defaultProjects, agents }
}
