import { EventType, type RunAgentInput, type AGUIEvent } from '@ag-ui/core'
import { EventSchema, RunAgentInputSchema } from '@ag-ui/core/schemas'
import { ask, model, type Ask } from '@piteser/core'

const selection = model.extend({
  botId: ask.shape.botId,
  attachmentIds: ask.shape.attachmentIds,
  project: ask.shape.project,
  projectVersion: ask.shape.projectVersion,
})

export function runInput(input: Ask): RunAgentInput {
  return {
    threadId: input.threadId,
    runId: input.runId,
    messages: [{ id: input.runId, role: 'user', content: input.prompt }],
    tools: [],
    context: [],
    state: {},
    forwardedProps: {
      provider: input.provider,
      model: input.model,
      ...(input.project ? { project: input.project, projectVersion: input.projectVersion } : {}),
      ...(input.botId ? { botId: input.botId } : {}),
      ...(input.attachmentIds ? { attachmentIds: input.attachmentIds } : {}),
    },
  }
}

// History, personal context and available actions come exclusively from the
// application. No system prompts or tool definitions come from a client.
export function parseInput(value: unknown): Ask {
  const input = RunAgentInputSchema.parse(value)
  const last = input.messages.at(-1)
  if (last?.role !== 'user' || typeof last.content !== 'string')
    throw new TypeError('Expected user text.')
  return ask.parse({
    threadId: input.threadId,
    runId: input.runId,
    prompt: last.content,
    ...selection.parse(input.forwardedProps),
  })
}

export function replyStream({ threadId, runId }: Ask, write: (frame: string) => void) {
  const messageId = runId + '-reply'
  const send = (event: AGUIEvent) => write('data: ' + JSON.stringify(event) + '\n\n')
  send({ type: EventType.RUN_STARTED, threadId, runId })
  let started = false
  return {
    delta(delta: string) {
      if (!started) {
        send({ type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' })
        started = true
      }
      send({ type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta })
    },
    finish() {
      if (started) send({ type: EventType.TEXT_MESSAGE_END, messageId })
      send({ type: EventType.RUN_FINISHED, threadId, runId })
    },
    error(message: string, code?: 'RUN_REJECTED') {
      send({ type: EventType.RUN_ERROR, message, ...(code ? { code } : {}) })
    },
  }
}

// RUN_STARTED opens the stream before validation. Only a server-confirmed
// missing receipt means the owner can safely retry the original draft.
export class RunRejected extends Error {}

// Decode the data-only SSE frames emitted by replyStream. A packet can end
// inside a UTF-8 code point or contain several events.
export async function readReply(response: Response, onText: (delta: string) => void) {
  if (!response.body) throw new Error('Missing response stream.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) throw new Error('Reply interrupted. Reopen the conversation to check its progress.')
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const event = EventSchema.parse(JSON.parse(line.slice(5)))
        switch (event.type) {
          case EventType.TEXT_MESSAGE_CONTENT:
            onText(event.delta)
            break
          case EventType.RUN_ERROR:
            if (event.code === 'RUN_REJECTED') throw new RunRejected(event.message)
            throw new Error(event.message)
          case EventType.RUN_FINISHED:
            return
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
