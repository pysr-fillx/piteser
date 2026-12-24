import type { ModelMessage } from '@tanstack/ai'
import {
  attachmentTypes,
  type AttachmentContent,
  type ChatContext,
  type Provider,
} from '@piteser/core'

// The pool exposes model names but no per-model modality catalogue. Restrict
// rich inputs to supported routes, while still allowing text on other models.
export function formats(provider: Provider, models: string[]) {
  return Object.fromEntries(
    models.map((model) => {
      const rich = provider !== 'codeo' || /^(?:gpt-(?:4o|4\.1|[56])(?:[-.]|$))/i.test(model)
      return [
        model,
        attachmentTypes.filter(
          (type) =>
            type.startsWith('text/') || (rich && (provider !== 'cod' || type.startsWith('image/'))),
        ),
      ]
    }),
  )
}

export function binaryFiles(files?: AttachmentContent[]) {
  return files?.filter(({ attachment }) => !attachment.type.startsWith('text/')) ?? []
}

export function latestMessage({ prompt, attachments, selection }: ChatContext): ModelMessage {
  if (!attachments?.length) return { role: 'user', content: prompt }
  const files = attachments.map(({ attachment: { name, type }, bytes }) => ({
    name,
    type,
    ...(type.startsWith('text/') ? { text: new TextDecoder().decode(bytes) } : {}),
  }))
  const content = JSON.stringify({ message: prompt, files })
  const binary = binaryFiles(attachments)
  if (selection.provider !== 'codeo' || !binary.length) return { role: 'user', content }
  return {
    role: 'user',
    content: [
      { type: 'text', content },
      ...binary.map(({ attachment: { name, type }, bytes }) => {
        const source = {
          type: 'data' as const,
          mimeType: type,
          value: Buffer.from(bytes).toString('base64'),
        }
        return type === 'application/pdf'
          ? { type: 'document' as const, source, metadata: { filename: name } }
          : { type: 'image' as const, source }
      }),
    ],
  }
}

export function claudeInput(prompt: string, files: AttachmentContent[]) {
  const parts = files.map(({ attachment: { type }, bytes }) => ({
    type: type === 'application/pdf' ? 'document' : 'image',
    source: { type: 'base64', media_type: type, data: Buffer.from(bytes).toString('base64') },
  }))
  const message = { role: 'user', content: [...parts, { type: 'text', text: prompt }] }
  return JSON.stringify({ type: 'user', message }) + '\n'
}
