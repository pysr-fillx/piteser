import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { createChatModel } from '@piteser/core/chat'
import type { AgentModel } from '@piteser/core/runner'
import type { Binding, Policy, Role, RunContext, Tool, ToolDefinition } from '@piteser/core/tools'
import { retryDefinition } from './approvals.ts'
import { awsTarget, awsTools } from './tools/aws.ts'
import type { Command } from './tools/command.ts'
import { githubTools, repositoryName } from './tools/github.ts'
import { journalTools } from './tools/journal.ts'

const members = z.array(z.enum(['owner', 'monitor', 'investigator'])).max(3)
const access = z.strictObject({ private: members, channel: members.optional() })
const id = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/)
const chat = z.strictObject({ accountId: id, channelId: id, threadId: id, read: access })
const config = z.strictObject({
  slack: chat.optional(),
  telegram: chat.optional(),
  github: z
    .strictObject({
      repository: repositoryName.toLowerCase(),
      retry: z.boolean().default(false),
      automate: z.boolean().default(false),
      read: access,
    })
    .optional(),
  aws: z
    .strictObject({
      target: awsTarget,
      automate: z.boolean().default(false),
      alarmName: z
        .string()
        .min(1)
        .max(255)
        .regex(/^[^\p{Cc}]+$/u)
        .optional(),
      service: access,
      logs: access,
    })
    .refine((value) => !value.automate || !!value.alarmName)
    .optional(),
})
type Grants = z.infer<typeof access>
export type Platform = {
  directory: string
  settings: z.infer<typeof config>
  model: AgentModel | undefined
  tools: Tool[]
  policy: Policy
  retry: ToolDefinition | undefined
}

export function ownerRun(): RunContext {
  return { runId: randomUUID(), actorId: 'owner', agentId: 'investigator', audience: 'private' }
}

// Grants belong to a configured target. Resolve the exact resource from its
// adapter rather than trusting a second, independently supplied identifier.
export function createPlatform(
  directory: string,
  input: unknown,
  model?: AgentModel,
  run?: Command,
): Platform {
  const settings = config.parse(input)
  const tools: Tool[] = []
  const roles: Role[] = []
  const bindings: Binding[] = []
  function bind(roleId: string, grants: Grants, group: Tool[]) {
    const resource = group[0]!.definition.resource
    roles.push({
      id: roleId,
      permissions: [...new Set(group.map((tool) => tool.definition.permission))],
    })
    for (const audience of ['private', 'channel'] as const) {
      for (const principalId of new Set(grants[audience])) {
        bindings.push({ principalId, roleId, resource, audiences: [audience] })
      }
    }
    tools.push(...group)
  }
  for (const source of ['slack', 'telegram'] as const) {
    const conversation = settings[source]
    if (conversation)
      bind(
        source === 'slack' ? 'Slack reader' : 'Telegram reader',
        conversation.read,
        journalTools(directory, { source, ...conversation }),
      )
  }
  let retry: ToolDefinition | undefined
  if (settings.github) {
    const group = githubTools(settings.github, run)
    bind('CI reader', settings.github.read, group)
    // Only an explicitly enabled private operator review can use this grant.
    // Keep the definition out of both the read registry and the model's catalog.
    if (settings.github.retry) {
      const resource = group[0]!.definition.resource
      retry = retryDefinition(resource)
      const roleId = 'Retry approver'
      roles.push({ id: roleId, permissions: [retry.permission] })
      for (const principalId of ['owner', 'investigator'])
        bindings.push({ roleId, principalId, resource, audiences: ['private'] })
    }
  }
  if (settings.aws) {
    const [service, logs] = awsTools(settings.aws.target, run)
    bind('Service reader', settings.aws.service, [service!])
    bind('Log reader', settings.aws.logs, [logs!])
  }
  return {
    directory,
    retry,
    model,
    tools,
    settings,
    policy: {
      principals: [
        { id: 'owner', kind: 'user' },
        { id: 'investigator', kind: 'agent' },
        { id: 'monitor', kind: 'service' },
      ],
      roles,
      bindings,
    },
  }
}

export function loadPlatform(directory: string): Platform {
  if (process.env.PITESER_TOOLS !== 'on') throw new Error('Tools are disabled.')
  try {
    const {
      PITESER_AGENT_URL: url,
      PITESER_AGENT_MODEL: model,
      PITESER_AGENT_API_KEY: key,
    } = process.env
    const provider =
      url || model || key
        ? createChatModel({ url: url ?? '', model: model ?? '', ...(key && { key }) })
        : undefined
    return createPlatform(
      directory,
      JSON.parse(readFileSync(join(directory, 'tools.json'), 'utf8')),
      provider,
    )
  } catch {
    throw new Error('Check tools.json and the agent configuration.')
  }
}
