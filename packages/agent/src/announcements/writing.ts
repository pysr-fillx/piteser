import { z } from 'zod'
import { projectNames } from '@piteser/core'
import { deadlineSignal } from '@piteser/core/deadlines'
import type { ReleaseCopy, ReleaseProject } from '@piteser/core/releases'
import { highlights, suitable } from '../releases/notes.ts'

const draft = z.strictObject({ post: z.string().trim().min(1).max(560).nullable() })

export async function writePost(
  key: ReleaseProject,
  body: string,
  generate: (input: ReleaseCopy, signal: AbortSignal) => AsyncIterable<string>,
  validPost: (text: string) => Promise<boolean>,
  signal: AbortSignal,
) {
  const notes = highlights(body)
  if (!notes.length) return
  const product = projectNames[key]
  async function ask(post?: string) {
    const deadline = AbortSignal.any([signal, deadlineSignal(90000)])
    deadline.throwIfAborted()
    const stream = generate({ product, highlights: notes, ...(post ? { post } : {}) }, deadline)
    let reply = ''
    for await (const chunk of stream) {
      deadline.throwIfAborted()
      if (reply.length + chunk.length > 2048) return ''
      reply += chunk
    }
    deadline.throwIfAborted()
    return reply.trim()
  }

  const reply = await ask()
  let post: string | null
  try {
    post = draft.parse(JSON.parse(reply)).post
  } catch {
    return
  }
  if (!post || !post.includes(product) || !suitable(post) || !post.isWellFormed()) return
  const numbers = new Set(notes.join(' ').match(/\d+(?:[.,]\d+)*%?/g))
  if (post.match(/\d+(?:[.,]\d+)*%?/g)?.some((value) => !numbers.has(value))) return
  if (!(await validPost(post))) return
  if ((await ask(post)) === 'PUBLISH') return post
}
