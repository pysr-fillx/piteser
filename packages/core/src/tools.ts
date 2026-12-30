// A connection identifies an installation. Its credentials stay in the adapter.
export type Integration = 'slack' | 'telegram' | 'telegram-personal' | 'github' | 'aws'
export type Connection = Readonly<{ integration: Integration; id: string }>
export type Resource = Readonly<{ connection: Connection; id: string }>

export type Audience = 'private' | 'channel'
export type Principal = Readonly<{ id: string; kind: 'user' | 'agent' | 'service' }>
export type Role = Readonly<{ id: string; permissions: readonly string[] }>
export type Binding = Readonly<{
  principalId: string
  roleId: string
  resource: Resource
  audiences: readonly Audience[]
}>
export type Policy = Readonly<{
  principals: readonly Principal[]
  roles: readonly Role[]
  bindings: readonly Binding[]
}>

// The host authenticates the caller and chooses the destination before retrieval.
// A model can propose a tool call, never its own identity, audience or connection.
export type RunContext = Readonly<{
  runId: string
  actorId: string
  agentId: string
  audience: Audience
}>
export type ToolDefinition = Readonly<{
  name: string
  description: string
  permission: string
  resource: Resource
  effect: 'read' | 'write'
  parameters: Readonly<Record<string, unknown>>
}>
export type Decision = Readonly<{ allowed: boolean; reason: string }>
export type Authorize = (context: RunContext, tool: ToolDefinition) => Decision

export type ToolCall = Readonly<{ name: string; input: unknown }>
export type ToolResult =
  | Readonly<{ ok: true; value: unknown }>
  | Readonly<{
      ok: false
      error: 'invalid' | 'denied' | 'failed' | 'cancelled' | 'approval-required'
    }>
export type Invoke = (call: ToolCall, signal: AbortSignal) => Promise<ToolResult>

export type Tool = Readonly<{
  definition: ToolDefinition
  // Preparing validates arguments without performing I/O. Only the executor
  // may run the resulting closure after it has authorized the bound resource.
  prepare: (input: unknown) => (signal: AbortSignal) => Promise<unknown>
}>

export function defineTool<T>(
  definition: ToolDefinition,
  parse: (input: unknown) => T,
  execute: (input: T, signal: AbortSignal) => Promise<unknown>,
): Tool {
  return {
    definition,
    prepare(input) {
      const args = parse(input)
      return (signal) => execute(args, signal)
    },
  }
}
