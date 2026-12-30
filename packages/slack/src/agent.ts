import { z } from 'zod'
import type { AgentSettings } from './config.ts'

const completion = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().trim().min(1) }) })).min(1),
})

// The configured agent receives one text prompt. Never pass the Slack envelope,
// journal, attachments or Slack credentials across this boundary.
export async function askAgent(
  settings: AgentSettings,
  prompt: string,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
) {
  signal.throwIfAborted()
  const response = await fetchImpl(settings.url, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      ...(settings.key && { authorization: 'Bearer ' + settings.key }),
    },
    body: JSON.stringify({
      model: settings.model,
      stream: false,
      messages: [
        {
          role: 'system',
          content:
            'You are Piteser, a Slack assistant. Answer the current message concisely in its language. Use Slack formatting. You have no tools, file access or prior conversation. Do not claim to have performed actions.',
        },
        { role: 'user', content: prompt },
      ],
    }),
    signal,
  })
  if (!response.ok) throw new Error('Agent request failed.')
  const result = completion.parse(await response.json())
  return result.choices[0]!.message.content
}
