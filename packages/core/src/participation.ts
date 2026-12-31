import { z } from 'zod'
import type { WorkDefinition, WorkStatus } from './work.ts'

export const automaticDecisionModel = 'gpt-6-luna'
// Keep the claim alive until the provider deadline and allow time to record its answer.
export const workAgentTimeoutMs = 120_000
export const workAgentLeaseMs = workAgentTimeoutMs + 10_000
const offlineAgents = ['design', 'qa', 'investigator'] as const
export const workAgentId = z.enum([...offlineAgents, 'engineer', 'exchange', 'mobile'])
export type WorkAgentId = z.infer<typeof workAgentId>
const defaultAgents: WorkAgentId[] = ['engineer', 'design', 'qa', 'investigator']
const modelName = z.string().trim().min(1).max(120)

// Work imported from a pull request may have a display suffix such as "shop #42".
// Keep namespace prefixes so similarly named repositories stay independent.
export function projectName(name?: string) {
  return (
    name
      ?.trim()
      .replace(/\s+#\d+$/, '')
      .trim() ?? ''
  )
}
export function projectKey(name?: string) {
  return projectName(name).toLowerCase()
}

export const projectTeams = z
  .array(
    z.strictObject({
      project: z.string().trim().min(1).max(80),
      focus: z.string().trim().min(1).max(600),
      agents: z
        .array(workAgentId)
        .min(1)
        .refine((roles) => new Set(roles).size === roles.length)
        .default(defaultAgents),
      model: modelName.optional(),
      models: z.partialRecord(workAgentId, modelName).optional(),
      requireModelMatch: z.boolean().optional(),
    }),
  )
  .refine(
    (teams) => new Set(teams.map((team) => projectKey(team.project))).size === teams.length,
    'Duplicate project',
  )

export type DecisionModels = Partial<Record<WorkAgentId, string>> & {
  defaultModel?: string
  projects?: z.infer<typeof projectTeams>
}

// A model can give a public reason and opt itself in or out. It has no way to
// name another agent, change the outcome, or request a tool invocation.
export const decision = z.strictObject({
  action: z.enum(['join', 'watch', 'pass']),
  reason: z.string().trim().min(1).max(280),
})
export type AgentDecision = z.infer<typeof decision>
export type DecisionContext = Pick<
  WorkDefinition,
  'title' | 'objective' | 'acceptanceCriteria' | 'project' | 'priority'
> & {
  status: WorkStatus
  evidence: number
  evidenceKinds: string[]
  workflowOutcomes: string[]
  pendingRequests: number
}

type WorkAgent = {
  name: string
  instructions: string
  decisionModel?: { name: string; decide: (context: DecisionContext) => AgentDecision }
}

function scope(context: DecisionContext) {
  return [context.project, context.title, context.objective, ...context.acceptanceCriteria].join(
    ' ',
  )
}

const interfaceWork =
  /\b(design|ui|ux|onboarding|navigation|mobile|desktop|sidebar|layout|accessibility|sign[ -]?in|screen)\b/i
const verification =
  /\b(qa|tests?|testing|verify|verification|regressions?|bugs?|reproduce|fix(es)?)\b/i
const deployment =
  /\b(deploy(ment|ing|ed)?s?|staging|production|ci|builds?|pipelines?|rollback|outage|incidents?)\b/i

export const workAgents: Record<WorkAgentId, WorkAgent> = {
  engineer: {
    name: 'Software engineer',
    instructions:
      'Your scope is application code. Join for API, business logic, frontend code and integration reviews. Pass on content-only edits, CI investigations and automated dependency updates. The delivery team handles those jobs.',
  },
  exchange: {
    name: 'Exchange specialist',
    instructions:
      'Join for exchange integrations including CEX authentication, read-only keys, OAuth, permissions, trading and payback. Pass on unrelated APIs, CI jobs and dependency maintenance.',
  },
  mobile: {
    name: 'Mobile engineer',
    instructions:
      'Join for native app screens, data flow, performance, device behavior and platform-specific failures. Pass on generic CI and dependency maintenance.',
  },
  design: {
    name: 'Design reviewer',
    instructions:
      'Join for user-facing screens, controls, UX copy, visual guides and accessibility. Pass on backend-only changes, dependency maintenance and CI incidents.',
    decisionModel: {
      name: 'Interface review v1',
      decide(context) {
        return interfaceWork.test(scope(context))
          ? { action: 'join', reason: 'I can review the interface and flag usability issues.' }
          : { action: 'pass', reason: 'This work has no interface changes to review.' }
      },
    },
  },
  qa: {
    name: 'QA reviewer',
    instructions:
      'Triage product behavior only. Pass for CI failures, automated dependency updates, infrastructure and documentation. For changes to product behavior or UI, watch until concrete reproduction steps or behavioral test results are supplied. Join only to assess those specific results. Workflow counts are insufficient.',
    decisionModel: {
      name: 'Evidence check v1',
      decide(context) {
        const text = scope(context)
        if (!interfaceWork.test(text) && !verification.test(text))
          return { action: 'pass', reason: 'I don’t see a behavior that needs testing.' }
        return context.evidence
          ? {
              action: 'join',
              reason: 'I can check the linked evidence against the completion criteria.',
            }
          : { action: 'watch', reason: 'I’ll join when someone links evidence to verify.' }
      },
    },
  },
  investigator: {
    name: 'Deployment investigator',
    instructions:
      'Join for explicit CI failures, broken dependency jobs, release readiness or operations incidents. Pass on application code reviews, including fixes and retry logic, unless a delivery incident is reported. Workflow links alone do not indicate a failure.',
    decisionModel: {
      name: 'Deployment review v1',
      decide(context) {
        return deployment.test(scope(context))
          ? { action: 'join', reason: 'I can investigate the build or deployment checks.' }
          : { action: 'pass', reason: 'There’s no build or deployment issue to investigate.' }
      },
    },
  },
}

export function agentsForProject(project: string | undefined, models: DecisionModels) {
  const key = projectKey(project)
  const team = models.projects?.find((entry) => projectKey(entry.project) === key)
  const roles = team?.agents ?? (models.defaultModel ? defaultAgents : offlineAgents)
  return roles.map((id) => {
    const agent = workAgents[id]
    const model = team?.models?.[id] ?? team?.model ?? models[id] ?? models.defaultModel
    // Explicit teams are AI-only. Never silently turn a missing model into a rule.
    if (!model && (team || !agent.decisionModel)) throw new Error('Missing project decision model.')
    return {
      ...agent,
      id,
      model,
      requireModelMatch: team?.requireModelMatch ?? false,
      key: key && (team || models.defaultModel) ? id + '@' + key : id,
      project: team?.project ?? (key && models.defaultModel ? key : null),
      focus: team?.focus,
    }
  })
}
export type ProjectAgent = ReturnType<typeof agentsForProject>[number]

// A change of provider model permits one fresh review without editing the Work.
// Pauses belong to the agent and persist across model changes.
export function modelChanged(configured: string | undefined, previous: string | null | undefined) {
  return !!configured && !!previous && configured !== previous
}

const id = z.int().positive()
export const participation = z.object({
  status: z.enum(['joined', 'watching', 'paused']),
  since: z.int().nonnegative(),
})
export type Participation = z.infer<typeof participation>
export const decisionEntry = z.object({
  id,
  workVersion: id,
  at: z.int().nonnegative(),
  model: z.string().nullable(),
  action: z.enum([
    ...decision.shape.action.options,
    'pending',
    'failed',
    'superseded',
    'paused',
    'ended',
  ]),
  reason: z.string(),
  trigger: z.string(),
})
export const participationCommand = z.strictObject({
  commandId: z.uuid(),
  action: z.enum(['pause', 'resume', 'review']),
  id,
  version: id,
  agentId: workAgentId,
  latest: id.nullable(),
})
export type ParticipationCommand = z.infer<typeof participationCommand>
