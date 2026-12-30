import type { Audience, Authorize, Policy, Principal, Resource } from './tools.ts'

function identifier(value: string) {
  return typeof value === 'string' && value.length > 0 && value === value.trim()
}

function validResource(resource: Resource) {
  return (
    identifier(resource?.id) &&
    identifier(resource.connection?.id) &&
    ['slack', 'telegram', 'telegram-personal', 'github', 'aws'].includes(
      resource.connection.integration,
    )
  )
}

function scope(id: string, resource: Resource, audience: Audience, permission: string) {
  // Provider IDs can contain delimiters. Compare the complete tuple exactly.
  const { integration, id: connection } = resource.connection
  return JSON.stringify([id, integration, connection, resource.id, audience, permission])
}

function deny(reason: string) {
  return { allowed: false, reason }
}

// Compile a snapshot so policy edits cannot partially change a running evaluator.
// A broken reference or duplicate identity invalidates the entire snapshot.
export function createAuthorizer(policy: Policy): Authorize {
  const invalid = () => deny('Invalid access policy')
  if (
    !Array.isArray(policy?.principals) ||
    !Array.isArray(policy.roles) ||
    !Array.isArray(policy.bindings)
  )
    return invalid

  const principals = new Map<string, Principal['kind']>()
  for (const principal of policy.principals) {
    if (
      !identifier(principal?.id) ||
      principals.has(principal.id) ||
      !['user', 'service', 'agent'].includes(principal.kind)
    )
      return invalid
    principals.set(principal.id, principal.kind)
  }
  const roles = new Map<string, readonly string[]>()
  for (const role of policy.roles) {
    if (
      !identifier(role?.id) ||
      roles.has(role.id) ||
      !Array.isArray(role.permissions) ||
      !role.permissions.every(identifier)
    )
      return invalid
    roles.set(role.id, role.permissions)
  }
  const grants = new Set<string>()
  for (const binding of policy.bindings) {
    const permissions = roles.get(binding?.roleId)
    if (
      !permissions ||
      !principals.has(binding.principalId) ||
      !validResource(binding.resource) ||
      !Array.isArray(binding.audiences)
    )
      return invalid
    for (const audience of binding.audiences) {
      if (audience !== 'private' && audience !== 'channel') return invalid
      for (const permission of permissions)
        grants.add(scope(binding.principalId, binding.resource, audience, permission))
    }
  }

  return (context, tool) => {
    if (
      !identifier(context?.runId) ||
      (context.audience !== 'private' && context.audience !== 'channel')
    )
      return deny('Invalid run context')
    const actor = principals.get(context.actorId)
    if (actor !== 'service' && actor !== 'user') return deny('Unknown caller')
    if (principals.get(context.agentId) !== 'agent') return deny('Unknown agent')
    if (
      !identifier(tool?.permission) ||
      !validResource(tool.resource) ||
      (tool.effect !== 'read' && tool.effect !== 'write')
    )
      return deny('Invalid tool')
    const granted = (id: string) =>
      grants.has(scope(id, tool.resource, context.audience, tool.permission))
    if (!granted(context.actorId)) return deny('Caller has no matching grant')
    if (!granted(context.agentId)) return deny('Agent has no matching grant')
    return { allowed: true, reason: 'Caller and agent both have access' }
  }
}
