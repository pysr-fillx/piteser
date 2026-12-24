import { writingStats } from '@piteser/core'

// Only the independent example editor supplies text here. A room's statistics
// cannot be used as input. Nothing is stored or sent to a model.
export function ownerExamples(examples: readonly string[]) {
  const stats = writingStats(examples)
  const guidance: string[] = []
  if (stats.messages === 0) return { guidance, stats }

  const often = (count: number) => count * 2 >= stats.messages
  const words = Math.round(stats.averageWords)
  if (words) {
    guidance.push(
      words === 1 ? 'Try a one-word reply.' : `Aim for about ${words} words per message.`,
    )
  }
  if (often(stats.withGreeting)) guidance.push('Open with a short greeting.')
  if (often(stats.withLineBreak)) guidance.push('Put separate ideas on separate lines.')
  if (often(stats.withQuestion)) guidance.push('Ask a direct question when you need an answer.')
  if (often(stats.withExclamation)) guidance.push('Use an exclamation mark to emphasize a point.')
  if (often(stats.withEmoji)) guidance.push('Use an emoji to convey tone.')
  else if (stats.withEmoji === 0) guidance.push('Keep the reply text-only.')
  return { guidance, stats }
}
