import { isDeepStrictEqual } from 'node:util'
import type { Invoke, ToolCall, ToolDefinition, ToolResult } from '../src/tools.ts'
import { deadlineSignal } from './deadlines.ts'

type Step = Readonly<{ id: string; call: ToolCall; result: ToolResult }>
type ModelRequest = Readonly<{
  prompt: string
  tools: readonly Pick<ToolDefinition, 'name' | 'description' | 'parameters'>[]
  steps: readonly Step[]
}>
export type AgentModel = (
  request: ModelRequest,
  signal: AbortSignal,
) => Promise<{ answer: string } | { id: string; call: ToolCall }>

type RunOptions = {
  prompt: string
  model: AgentModel
  tools: readonly ToolDefinition[]
  invoke: Invoke
  signal: AbortSignal
  maxCalls?: number
  timeoutMs?: number
}

// Adapters own source-specific redaction. Also keep common credential fields and
// recognizable tokens out of prompts, tool results and the returned answer.
function redact(text: string) {
  if (
    /-----BEGIN [^-]*PRIVATE KEY|:\/\/[^/\s]*:[^/\s]*@|[?&](?:sig(?:nature)?|x-amz-signature)=/i.test(
      text,
    )
  )
    return '[redacted]'
  return text
    .replace(
      /\b(?:(?:Bearer|Basic)\s+|xox[baprs]-|xapp-|gh[pousr]_|github_pat_|sk-|eyJ[\w-]+\.eyJ)[\w./+=-]+/gi,
      '[redacted]',
    )
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b\d{6,}:[:\w-]{25,}/g, '[redacted]')
    .replace(
      /\b((?:api[_-]?key|password|secret|(?:access[_-]?)?token)["']?\s*[:=]\s*)[^\s,;]+/gi,
      '$1[redacted]',
    )
}

function snapshot<T>(value: T, limit: number): T {
  const json = JSON.stringify(value, (key, item: unknown) => {
    if (
      /^(?:authorization|cookie|password|secret|api[_-]?key|(?:(?:access|refresh|session)[_-]?)?token)$/i.test(
        key,
      )
    )
      return '[redacted]'
    return typeof item === 'string' ? redact(item) : item
  })
  if (!json || Buffer.byteLength(json) > limit) throw new Error('Agent data exceeds budget.')
  return JSON.parse(json)
}

async function drive(options: RunOptions, signal: AbortSignal, limit: number) {
  const { prompt, tools, model, invoke } = options
  if (!prompt.trim() || Buffer.byteLength(prompt) > 40_000 || tools.length > 64)
    throw new Error('Invalid agent request.')
  // Snapshot only public descriptors. Never spread the executor, connection or
  // run context into a provider request, even for an in-process model.
  const catalog = tools.map(({ name, description, parameters }) => ({
    name,
    description,
    parameters,
  }))
  const names = new Set(catalog.map((tool) => tool.name))
  if (names.size !== catalog.length || catalog.some(({ name }) => !/^[\w-]{1,64}$/.test(name)))
    throw new Error('Invalid tool catalog.')
  const steps: Step[] = []
  while (true) {
    signal.throwIfAborted()
    const request: ModelRequest = { prompt, tools: steps.length < limit ? catalog : [], steps }
    const reply = await model(snapshot(request, 192 * 1024), signal)
    signal.throwIfAborted()
    if ('answer' in reply) {
      if (
        'call' in reply ||
        typeof reply.answer !== 'string' ||
        !reply.answer.trim() ||
        Buffer.byteLength(reply.answer) > 16_384
      )
        throw new Error('Invalid answer.')
      return { answer: redact(reply.answer.trim()), calls: steps.length }
    }
    const { id, call } = reply
    if (
      steps.length >= limit ||
      typeof id !== 'string' ||
      !/^[\w-]{1,128}$/.test(id) ||
      !names.has(call.name) ||
      !call.input ||
      typeof call.input !== 'object' ||
      Array.isArray(call.input)
    )
      throw new Error('Invalid tool call.')
    const next = snapshot({ name: call.name, input: call.input }, 16_384)
    // Reject rather than rewrite credential-bearing arguments. Compare parsed
    // objects so reordering JSON properties cannot sidestep the repeat limit.
    if (
      !isDeepStrictEqual(call.input, next.input) ||
      steps.some((step) => step.id === id || isDeepStrictEqual(step.call, next))
    )
      throw new Error('Unsafe or repeated tool call.')
    const result = await invoke(next, signal)
    signal.throwIfAborted()
    if (!result.ok && result.error === 'cancelled') throw new Error('Tool cancelled.')
    steps.push({ id, call: next, result: snapshot(result, 128 * 1024) })
  }
}

export async function runAgent(options: RunOptions): Promise<{ answer: string; calls: number }> {
  const { maxCalls = 6, timeoutMs = 90_000 } = options
  if (
    !Number.isInteger(maxCalls) ||
    maxCalls < 0 ||
    maxCalls > 12 ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 300_000
  )
    throw new Error('Invalid agent budget.')
  const signal = AbortSignal.any([options.signal, deadlineSignal(timeoutMs)])
  // Signal-aware transports stop in-flight work. Racing also bounds the caller
  // when a provider ignores cancellation. drive checks again after every await.
  const stopped = Promise.withResolvers<never>()
  const abort = () => stopped.reject(new Error('Agent interrupted.'))
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([drive(options, signal, maxCalls), stopped.promise])
  } catch {
    // Never forward provider errors, raw model output, or caller abort reasons.
    if (options.signal.aborted) throw new DOMException('Agent stopped.', 'AbortError')
    if (signal.aborted) throw new DOMException('Agent timed out.', 'TimeoutError')
    throw new Error('Agent run failed.')
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
