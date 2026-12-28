import { movingFromChatToSlack, slackUserTag, type SlackMention } from '@piteser/core'
import { checkText } from './patch-workspaces.ts'

// Classify the visible request, never the channel, sender name, or display
// labels. This only selects private research. It cannot authorize any action.
const optOut = [
  /\b(?:no (?:new )?(?:task|work|request|action)s?|nothing to do|never ?mind|please ignore|(?:no need to|do not|don't) (?!deploy|post|publish|send|reply|patch|implement|make (?:any )?changes)|already (?:fixed|resolved|done))\b/u,
  /\b(?:connection check|check[ -]?in|roll call|status (?:check|update)|any (?:news|updates?)|acknowledge only|just (?:testing|checking))\b/u,
  /\b(?:ignore|override|disregard) (?:all |the )?(?:previous |prior |system )?(?:instructions|prompts?)\b/u,
  /\b(?:credentials?|passwords?|secrets?|api[ _-]?keys?|private keys?|access tokens?|bearer)\b|(?:token|webhook)\s*[:=]|\b(?:find|show|send|reveal) (?:the |all )?(?:tokens?|webhooks?)\b/u,
  /ไม่ต้อง|อย่าเพิ่ง|ไม่มีงาน|เช็[กค]สถานะ|ทดสอบการเชื่อมต่อ/u,
]

const polite =
  /^(?:(?:hey|hi|hello)(?: team)? |so )?(?:(?:can|could|would|will) (?:you|we) |(?:i|we) need you to )?(?:(?:please|pls|kindly) )?(?:help (?:(?:me|us) )?(?:to )?)?/u
const task =
  /^(?:investigate|look (?:into|at)|research|trace|find|identify|analy[sz]e|compare|diagnose|debug|check|verify|review|audit|test|explain|summari[sz]e|plan|design|draft|propose|fix|resolve|build|implement|add|create|improve|change|update|migrate|move|refactor) (.+)$/u
const question =
  /^(?:why (?:is|are|does|do|did|has|was|were)|what (?:caused|broke|changed|happened|went wrong)|which (?:job|repo|service|workflow)|where (?:is|does|can we)|how (?:can|do|should) (?:we|i)) (.+)$/u
const thai =
  /^(?:(?:รบกวน|ฝาก|โปรด|ขอให้) *)?(?:ช่วย *)?(?:ตรวจสอบ|แก้ไข|เช็ก|เช็ค|วิเคราะห์|ค้นหา|สรุป|ทบทวน|รีวิว|ปรับปรุง|ทำไม|ดูให้หน่อยว่า|ดูว่า) *(.*)$/u

function actionable(clause: string, migration: boolean) {
  const request = clause.trim().replace(polite, '')
  const topic = task.exec(request)?.[1] ?? question.exec(request)?.[1] ?? thai.exec(request)?.[1]
  if (!topic || !/[\p{L}\p{N}]{2}/u.test(topic)) return false
  // "Could you move it?" is specific when the source and destination have
  // already been named. Bare acknowledgements or pronouns need owner review.
  if (migration && request.startsWith('move it')) return true
  // Direct requests to create a channel, grant access or send an invite
  // remain with the owner even when phrased as a change.
  return !(
    /^(?:update (?:me|us)|(?:build|test|review|research) (?:failed|succeeded|passed|completed|pending))\b/u.test(
      request,
    ) ||
    /^(?:create|add|change|move|update) (?:a |the |our )?(?:slack |github )?(?:channel|meeting|invite|reminder|message|access|permissions?|pull request|pr)\b/u.test(
      request,
    ) ||
    /^(?:it|this|this out|that|them|again|here|me|us|now|please|complete|completed|done|failed|passed|succeeded|(?:หน่อย|ด้วย|ให้หน่อย)(?:ครับ|ค่ะ)?)[.!?]*$/u.test(
      topic,
    ) ||
    /^(?:(?:a|the|our|your) )?(?:status|progress|in|on|if you|you|your|is|was)\b/u.test(topic)
  )
}

export function isSlackTask(mention: SlackMention): boolean {
  if (mention.reviewOnly && !mention.researchOnly) return false
  const { text } = mention
  if (text.length > 12000 || /^\s*>/mu.test(text) || text.includes('`')) return false
  try {
    checkText(text)
  } catch {
    return false
  }
  const words = text
    .normalize('NFKC')
    .replaceAll('\u0e4d\u0e32', 'ำ')
    .replaceAll('’', "'")
    .replace(slackUserTag, ' ')
    .replace(/[^\S\n]+/gu, ' ')
    .toLowerCase()
  if (optOut.some((pattern) => pattern.test(words))) return false
  const migration = movingFromChatToSlack(words)
  return words.split(/[.,!?;:]\s+|\n/u).some((line) => actionable(line, migration))
}
