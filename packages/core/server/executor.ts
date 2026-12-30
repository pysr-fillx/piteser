import type {
  Authorize,
  Invoke,
  RunContext,
  Tool,
  ToolDefinition,
  ToolResult,
} from '../src/tools.ts'
import type { ToolAudit } from './audit.ts'
import { deadlineSignal } from './deadlines.ts'

function boundedJson(value: unknown, bytes: number): unknown {
  const json = JSON.stringify(value)
  if (!json || Buffer.byteLength(json) > bytes) throw new Error('Invalid tool payload')
  return JSON.parse(json)
}

async function execute(tool: Tool, input: unknown, parent: AbortSignal): Promise<ToolResult> {
  let run: ReturnType<Tool['prepare']>
  try {
    run = tool.prepare(boundedJson(input, 32 * 1024))
  } catch {
    return { ok: false, error: 'invalid' }
  }

  // A broken adapter might ignore cancellation. Stop waiting even in that case.
  const signal = AbortSignal.any([parent, deadlineSignal(15_000)])
  const stopped = Promise.withResolvers<never>()
  const abort = () => stopped.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try {
    const value = await Promise.race([
      stopped.promise,
      Promise.resolve().then(() => {
        signal.throwIfAborted()
        return run(signal)
      }),
    ])
    signal.throwIfAborted()
    return { ok: true, value: boundedJson(value, 128 * 1024) }
  } catch {
    return { ok: false, error: parent.aborted ? 'cancelled' : 'failed' }
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export function createExecutor(
  tools: readonly Tool[],
  authorize: Authorize,
  audit: Pick<ToolAudit, 'append'>,
) {
  const registry = new Map<string, Tool>()
  for (const tool of tools) {
    const { name } = tool.definition
    if (!name.trim() || registry.has(name))
      throw new Error('Tool names must be unique and nonempty')
    registry.set(name, { definition: structuredClone(tool.definition), prepare: tool.prepare })
  }

  function forRun(context: RunContext) {
    const identity = Object.freeze({ ...context })
    function allowed(definition: ToolDefinition) {
      try {
        return authorize(identity, definition).allowed === true
      } catch {
        return false
      }
    }
    const listed = [...registry.values()]
      .filter(({ definition }) => allowed(definition))
      .map(({ definition }) => structuredClone(definition))

    const invoke: Invoke = async (call, signal) => {
      // Discovery is advisory. Recheck the original resource on every call,
      // including attempts to use names the model was never shown.
      const tool = registry.get(call.name)
      const definition = tool?.definition
      let result: ToolResult
      if (!tool || !definition || !allowed(definition)) result = { ok: false, error: 'denied' }
      else if (signal.aborted) result = { ok: false, error: 'cancelled' }
      // A matching grant cannot stand in for approval of a specific action.
      else if (definition.effect !== 'read') result = { ok: false, error: 'approval-required' }
      else result = await execute(tool, call.input, signal)
      try {
        audit.append({
          ...identity,
          tool: definition?.name ?? '(unknown)',
          permission: definition?.permission ?? '',
          resource: definition?.resource ?? null,
          outcome: result.ok ? 'allowed' : result.error,
        })
      } catch {
        return { ok: false, error: 'failed' }
      }
      return result
    }
    return { tools: listed, invoke }
  }
  return { forRun }
}
