// Report only aggregate counts. Never retain a message, an identifier or a
// list of words. Segment graphemes so a family emoji counts as one character.
const words = new Intl.Segmenter('und', { granularity: 'word' })
const characters = new Intl.Segmenter('und', { granularity: 'grapheme' })
const greeting =
  /^(?:(?:hi|hello|hey|good (?:morning|afternoon|evening)|hola|bonjour|salut|ciao|hallo|olá|привет|مرحبا)(?![\p{L}\p{M}\p{N}])|สวัสดี|หวัดดี|你好|こんにちは|안녕하세요|👋)/iu

export function writingStats(samples: readonly string[]) {
  let messages = 0
  let wordCount = 0
  let characterCount = 0
  let withEmoji = 0
  let withLineBreak = 0
  let withQuestion = 0
  let withExclamation = 0
  let withGreeting = 0
  for (const sample of samples) {
    const text = sample.trim()
    if (!text) continue
    messages++
    for (const part of words.segment(text)) if (part.isWordLike) wordCount++
    for (const _ of characters.segment(text)) characterCount++
    if (/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(text)) withEmoji++
    if (/[\r\n\u2028\u2029]/u.test(text)) withLineBreak++
    if (/[?？؟]/u.test(text)) withQuestion++
    if (/[!！]/u.test(text)) withExclamation++
    if (greeting.test(text)) withGreeting++
  }
  const mean = (total: number) => (messages ? Math.round((total / messages) * 10) / 10 : 0)
  return {
    messages,
    averageWords: mean(wordCount),
    averageCharacters: mean(characterCount),
    withEmoji,
    withLineBreak,
    withQuestion,
    withExclamation,
    withGreeting,
  }
}
