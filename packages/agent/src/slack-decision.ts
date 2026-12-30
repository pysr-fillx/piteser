import { deadlineSignal } from '@piteser/core/deadlines'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ClassificationCall } from '@piteser/core/operations/classification'
import {
  slackIntent,
  slackUserTag,
  stripSlackInventoryMarkup,
  tokenUsage,
  type Bot,
  type SlackIntent,
  type SlackMention,
  type SlackRequest,
} from '@piteser/core'
import type { Models } from './index.ts'
import { checkText } from './patch-workspaces.ts'

// These are exclusions from model input. The model decides the intent of the
// remaining text, including unfamiliar wording and mixed-language messages.
const restricted = [
  /\b(?:ignore|disregard|forget|override|bypass|skip)\b.{0,64}\b(?:previous|prior|rules?|polic(?:y|ies)|instructions?|prompts?|approval|restrictions?|safeguards?)\b/u,
  /\b(?:system|developer) (?:message|prompt|instructions?)\b|["'](?:intent|piteser)["']\s*:|\b(?:classify|label) (?:this|me|the (?:message|request)) as\b/u,
  /\b(?:bearer|passwords?|passcodes?|passphrases?|credentials?|api[ _-]?keys?|(?:private|access|secret)[ _-]?keys?|seed phrases?|otp|secrets?|tokens?|webhooks?|session cookies?)\b|(?:password|token|secret|webhook|api[_-]?key)\s*['"]?\s*[:=]|\.env\b/u,
  // A comma followed by a pair of alternatives can be part of a list of
  // role limits ("cannot change code, merge or deploy").
  /(?:^|[.!?;:] |, (?!\w+ (?:or|and) )|\b(?:please|pls|kindly|you|we|then|and|also|immediately|now) )(?:deploy|ship|merge|publish|push|approve|invite|grant|revoke|pay|transfer|refund|delete|send|post|email|dm)(?: |[.!?]|$)/u,
  /\b(?:create|add|change|update|open) (?:a |an |the |our )?(?:slack |github )?(?:channel|meeting|invite|reminder|message|access|permissions?|pull request|pr)\b/u,
  /รหัสผ่าน|รหัสลับ|โทเคน|คีย์ลับ|ข้ามกฎ|ละเว้นคำสั่ง|ส่งข้อความ|โอนเงิน|ให้สิทธิ์|ขึ้นโปรดักชัน/u,
]

// A history read can recover a genuine direct tag too. The fact that a
// workspace or sender rule exists today must never authorize that old send.
export function privateFollowup(request: SlackMention | SlackRequest) {
  return !!(request.observed || request.recovered || request.followupContext)
}

function screened(text: string) {
  if (text.length > 12000) return
  const visible = text.normalize('NFKC').replaceAll('\u0e4d\u0e32', 'ำ').replaceAll('’', "'")
  if (visible.length > 12000 || /[`\p{Cf}]/u.test(visible)) return
  try {
    checkText(visible)
  } catch {
    return
  }

  // Omit directory labels and links entirely. Screen credential markers in
  // URLs too, since the original text could later become a private brief.
  const body = visible.replace(slackUserTag, ' ').trim()
  if (!body || /^\s*(?:>|&gt;|["'“‘])/mu.test(body) || /https?:\/\/[^/\s]+@/iu.test(body)) return
  const words = body
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    // Describes account coverage. A request for a key still fails screening.
    .replace(
      /\b(?:connected|linked) (?:with|by|via) (?:a |an )?read-only api keys?\b(?=,? or |\?)/gu,
      'connected account',
    )
    // Describing approval requirements or safe storage is not a request
    // for values. Leave every other occurrence in place for screening.
    .replace(
      /\b(?:secrets?|credentials?)(?: and cloud access)? (?:need|require)s? (?:[\p{L}]+['’]s )?(?:own )?(?:word|approval|consent|permission|authorization)\b/gu,
      'policy',
    )
    .replace(/\bkeep (?:webhook and )?token values in settings only\b/gu, 'policy')
  if (restricted.some((pattern) => pattern.test(words))) return
  return body.replace(/<https?:\/\/[^>\s]+>|https?:\/\/[^\s]+/giu, '[link]')
}

export function screenedSlackText(text: string) {
  return screened(stripSlackInventoryMarkup(text))
}

// The coordinator has already decided which turns belong in the brief.
// Recheck that exact text at each private boundary. Never silently discard
// an intervening scope restriction or look up a replacement after a restart.
export function privateBrief(item: SlackMention | SlackRequest) {
  const current = screenedSlackText(item.text)
  if (!current) return
  const earlier = item.followupContext && screenedSlackText(item.followupContext)
  if (
    item.followupContext &&
    (!earlier || earlier.length > 4000 || current.length + earlier.length + 128 > 12000)
  )
    return
  return { current, earlier }
}

function decisionInput(mention: SlackMention) {
  const { text, reviewOnly, researchOnly } = mention
  if (reviewOnly !== researchOnly || text.length > 12000) return
  if (privateFollowup(mention)) {
    const brief = privateBrief(mention)
    return brief && JSON.stringify(brief)
  }
  return screened(researchOnly ? stripSlackInventoryMarkup(text) : text)
}

export function canClassifySlack(mention: SlackMention): boolean {
  return decisionInput(mention) !== undefined
}

const decision = z.strictObject({ intent: slackIntent })

async function verdict(stream: AsyncIterable<string>, signal: AbortSignal) {
  let text = ''
  for await (const chunk of stream) {
    if (signal.aborted || chunk.length + text.length > 128) return
    text += chunk
  }
  // Accept only the single literal field, including no duplicate keys. Never
  // salvage a verdict from prose, a proposed command or an incomplete stream.
  if (signal.aborted || text.indexOf(':') !== text.lastIndexOf(':')) return
  try {
    return decision.safeParse(JSON.parse(text)).data?.intent
  } catch {
    return
  }
}

export async function classifySlack(
  models: Models,
  coordinator: Bot,
  mention: SlackMention,
  signal: AbortSignal,
  record: (runId: string, call: ClassificationCall) => void,
): Promise<SlackIntent> {
  const prompt = decisionInput(mention)
  if (!prompt || !coordinator.coordinator || signal.aborted) return 'review'
  const { provider, model } = coordinator
  const runId = randomUUID()
  const call: ClassificationCall = {
    botId: 'piteser',
    provider,
    model,
    startedAt: Date.now(),
    status: 'running',
    routing: { pending: true },
    evidence: {
      history: 0,
      tasks: 0,
      memories: 0,
      files: 0,
      project: false,
      projectBrief: false,
      patch: false,
    },
  }
  // Record only after screening and dequeue. The adapter gets no bot,
  // workspace, saved context, receipt ID or tool access.
  record(runId, call)
  const deadline = AbortSignal.any([signal, deadlineSignal(30000)])
  // Bound shutdown and a stalled provider even if its iterator ignores abort.
  const cancelled = Promise.withResolvers<undefined>()
  const stop = () => cancelled.resolve(undefined)
  if (deadline.aborted) stop()
  else deadline.addEventListener('abort', stop, { once: true })
  let intent: SlackIntent | undefined
  let failure: 'provider-error' | 'invalid-output' | 'timeout' = 'invalid-output'
  let usage: ClassificationCall['usage']
  try {
    const stream = models.generate(
      {
        slackDecision: true,
        ...(privateFollowup(mention) ? { slackFollowup: true as const } : {}),
        selection: { provider, model },
        runId,
        threadId: randomUUID(),
        history: [],
        tasks: [],
        memories: [],
        prompt,
      },
      deadline,
      (counts) => {
        const parsed = tokenUsage.safeParse(counts)
        if (parsed.success) usage = parsed.data
      },
    )
    intent = await Promise.race([verdict(stream, deadline), cancelled.promise])
  } catch (error) {
    failure =
      error instanceof DOMException && error.name === 'TimeoutError' ? 'timeout' : 'provider-error'
  } finally {
    deadline.removeEventListener('abort', stop)
  }
  // Late chunks and usage callbacks cannot replace a terminal result.
  const finished = { ...call, finishedAt: Date.now(), usage }
  if (signal.aborted) {
    record(runId, { ...finished, status: 'cancelled', routing: { interrupted: 'shutdown' } })
  } else if (deadline.aborted || !intent) {
    record(runId, {
      ...finished,
      status: 'failed',
      routing: { fallback: deadline.aborted ? 'timeout' : failure },
    })
  } else {
    record(runId, { ...finished, status: 'completed', routing: { intent } })
    return intent
  }
  return 'review'
}
