import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  slackIntent,
  slackUserTag,
  stripSlackStatusMarkup,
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

// Slack renders endpoint patterns, repository names and revisions as inline
// code. Permit these in the private research path only. Leave code fences,
// commands, traversal and shell syntax intact so screening rejects them.
function inventoryText(text: string) {
  return stripSlackStatusMarkup(text).replace(
    /`(main|[a-fA-F\d]{7,40}|[\w-]+\/\w[\w.-]*|(?:\/[\w-]+)+(?:\/\*)?)`/gu,
    '$1',
  )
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

// The same checked text goes to the classifier and the automatic Board
// assignment. An unsuitable earlier request never blocks the current one.
export function privateBrief(item: SlackMention | SlackRequest) {
  const current = screened(inventoryText(item.text))
  if (!current) return
  const earlier = item.followupContext && screened(inventoryText(item.followupContext))
  return {
    current,
    earlier: earlier && current.length + earlier.length + 128 <= 12000 ? earlier : undefined,
  }
}

function decisionInput(mention: SlackMention) {
  const { text, reviewOnly, researchOnly } = mention
  if (reviewOnly !== researchOnly || text.length > 12000) return
  if (privateFollowup(mention)) {
    const brief = privateBrief(mention)
    return brief && JSON.stringify(brief)
  }
  return screened(researchOnly ? stripSlackStatusMarkup(text) : text)
}

export function canClassifySlack(mention: SlackMention): boolean {
  return decisionInput(mention) !== undefined
}

const decision = z.strictObject({ intent: slackIntent })

async function verdict(stream: AsyncIterable<string>, signal: AbortSignal): Promise<SlackIntent> {
  let text = ''
  for await (const chunk of stream) {
    if (signal.aborted || chunk.length + text.length > 128) return 'review'
    text += chunk
  }
  // Accept only the single literal field, including no duplicate keys. Never
  // salvage a verdict from prose, a proposed command or an incomplete stream.
  if (signal.aborted || text.indexOf(':') !== text.lastIndexOf(':')) return 'review'
  return decision.parse(JSON.parse(text)).intent
}

export async function classifySlack(
  models: Models,
  coordinator: Bot,
  mention: SlackMention,
  signal: AbortSignal,
): Promise<SlackIntent> {
  const prompt = decisionInput(mention)
  if (!prompt || !coordinator.coordinator || signal.aborted) return 'review'
  const { provider, model } = coordinator
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30000)])
  // Bound shutdown and a stalled provider even if its iterator ignores abort.
  const cancelled = Promise.withResolvers<SlackIntent>()
  const stop = () => cancelled.resolve('review')
  deadline.addEventListener('abort', stop, { once: true })
  try {
    const stream = models.generate(
      {
        slackDecision: true,
        ...(privateFollowup(mention) ? { slackFollowup: true as const } : {}),
        selection: { provider, model },
        runId: randomUUID(),
        threadId: randomUUID(),
        history: [],
        tasks: [],
        memories: [],
        prompt,
      },
      deadline,
    )
    return await Promise.race([verdict(stream, deadline), cancelled.promise])
  } catch {
    return 'review'
  } finally {
    deadline.removeEventListener('abort', stop)
  }
}
