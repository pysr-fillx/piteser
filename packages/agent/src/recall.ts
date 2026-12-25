import type { Memory } from '@piteser/core'
import { learnFromPrompt, normalizeMemory, preferenceKey } from './learn.ts'

const budget = 6000 // Serialized characters, including quotes, escapes and separators.
const words = new Intl.Segmenter('und', { granularity: 'word' })
const skip = new Set(
  [
    'a about am an and are as at be by can could did do does for from had has have he help her his how i if in is it its me my of on or our please remember she should tell that the their them they this to was we were what when where which who why will with would you your',
    'กรุณา กับ การ ของ ขอ คำ คือ จะ ช่วย ที่ นั้น นี้ ผม เรา เป็น เพื่อ และ ว่า ให้ ใน ได้ หน่อย ครับ ค่ะ ไหม',
  ]
    .join(' ')
    .split(' ')
    .map((word) => word.normalize('NFKC')),
)

function keys(text: string) {
  const terms = new Set<string>()
  // Segment first. Compatibility normalization can split Thai vowels before
  // the dictionary sees them. ICU also joins embedded Latin names to Thai.
  const separated = text.replace(/\p{Script=Thai}+/gu, ' $& ').replace(/[._]/g, ' ')
  for (const { isWordLike, segment } of words.segment(separated)) {
    if (!isWordLike) continue
    const term = segment.normalize('NFKC').toLowerCase().replaceAll('’', "'").replace(/'s$/u, '')
    if (skip.has(term) || /^\d+$/.test(term)) continue
    // Fold regular English plurals while retaining words like status and analysis.
    const plural = /^[a-z]{3,}s$/.test(term) && !/(?:is|us|ss)$/.test(term)
    terms.add(plural ? term.slice(0, -1) : term)
  }
  return terms
}

// Keep short, general communication preferences useful even when their
// vocabulary does not overlap the current topic.
function standing(text: string) {
  return (
    text.length <= 240 &&
    !/[.!?。]|\b(?:for|when|unless|during|except|only|about)\b|(?:สำหรับ|เฉพาะ|เวลา|ถ้า)/u.test(
      text,
    ) &&
    (!!preferenceKey(text) ||
      /^(?:always |please )?(?:(?:reply|respond|answer) (?:in|with|using)|call me|address me)\b/u.test(
        text,
      ) ||
      /^(?:(?:i|we) (?:prefer|use)|use|my preference)\b.*\b(?:replies|responses|answers|language|bullets|units|metric|concise|brief)\b/u.test(
        text,
      ) ||
      /^(?:ผม|ฉัน|ดิฉัน|เรา)ชอบ(?:คำตอบ|ข้อความ)(?:สั้น|กระชับ|ละเอียด|ภาษา)/u.test(text) ||
      /^(?:กรุณา|ช่วย|(?:ผม|ฉัน|ดิฉัน|เรา)?ชอบให้)?(?:ตอบเป็น|ตอบแบบ|เรียกฉันว่า|เรียกผมว่า|ใช้ภาษา)/u.test(
        text,
      ))
  )
}

function followUp(text: string) {
  return (
    text.length <= 120 &&
    (/\b(?:it|that|those|again|same|shorter|longer)\b|^(?:please )?(?:continue|go on|tell me more)\b/i.test(
      text,
    ) ||
      /(?:อันนี้|เรื่องนี้|อีกครั้ง|ต่อเลย|แบบเดิม|ต่อจาก|สั้นลง)/u.test(text))
  )
}

type Entry = { memory: Memory; order: number; terms: Set<string>; key: string }

// Definition postings share the same lifecycle as normal terms. The leading
// NUL keeps them separate from all word tokens, including multi-word keys.
const definitionTerm = (source: 'manual' | 'learned', key: string) => '\0' + source + ':' + key

function manualDefinition(text: string) {
  if (/\bmeans?\b|หมายถึง/iu.test(text)) return learnFromPrompt(text)[0]?.key
}

/** A disposable index over committed projections. No second on-disk copy. */
export class MemoryIndex {
  private readonly entries = new Map<string, Entry>()
  private readonly postings = new Map<string, Set<Entry>>()
  private readonly preferences = new Set<Entry>()
  private readonly copies = new Map<string, number>()
  private order = 0

  constructor(newestFirst: readonly Memory[]) {
    for (const memory of newestFirst.toReversed()) this.upsert(memory)
  }

  hasText(text: string) {
    return this.copies.has(normalizeMemory(text))
  }

  definition(key: string): Memory | undefined {
    const matches =
      this.postings.get(definitionTerm('manual', key)) ??
      this.postings.get(definitionTerm('learned', key))
    return matches && Array.from(matches).at(-1)?.memory
  }

  private overridden(memory: Memory) {
    const key = memory.learned?.key ?? preferenceKey(memory.text)
    if (key?.startsWith('preference:')) return this.definition(key)?.id !== memory.id
    return key && this.postings.has(definitionTerm('manual', key))
  }

  upsert(memory: Memory) {
    this.remove(memory.id)
    const entry = {
      memory,
      order: ++this.order,
      terms: keys(memory.text),
      key: normalizeMemory(memory.text),
    }
    const definition =
      preferenceKey(entry.key) ??
      (memory.learned ? memory.learned.key : manualDefinition(memory.text))
    if (definition)
      entry.terms.add(definitionTerm(memory.learned ? 'learned' : 'manual', definition))
    this.entries.set(memory.id, entry)
    this.copies.set(entry.key, (this.copies.get(entry.key) ?? 0) + 1)
    if (standing(entry.key)) this.preferences.add(entry)
    for (const term of entry.terms) {
      const matches = this.postings.get(term)
      if (matches) matches.add(entry)
      else this.postings.set(term, new Set([entry]))
    }
  }

  remove(id: string) {
    const entry = this.entries.get(id)
    if (!entry) return
    this.entries.delete(id)
    this.preferences.delete(entry)
    const count = this.copies.get(entry.key)!
    if (count === 1) this.copies.delete(entry.key)
    else this.copies.set(entry.key, count - 1)
    for (const term of entry.terms) {
      const matches = this.postings.get(term)
      matches?.delete(entry)
      if (!matches?.size) this.postings.delete(term)
    }
  }

  private rank(text: string) {
    const scores = new Map<Entry, number>()
    let strongest = 0
    for (const term of keys(text)) {
      const matches = this.postings.get(term)
      if (!matches) continue
      // Each distinct term scores once. Rare names carry more weight than
      // incidental vocabulary. Frequency in a long note cannot buy rank.
      const weight = Math.log1p(this.entries.size / matches.size)
      for (const entry of matches) {
        if (this.overridden(entry.memory)) continue
        strongest = Math.max(strongest, weight)
        scores.set(entry, (scores.get(entry) ?? 0) + weight)
      }
    }
    return [...scores]
      .filter(([, score]) => score >= strongest / 2)
      .sort(([a, x], [b, y]) => y - x || b.order - a.order)
      .map(([entry]) => entry)
  }

  select(prompt: string, priorPrompts: readonly string[]): Memory[] {
    const ranked = this.rank(prompt)
    const previous = priorPrompts.at(-1)
    // Only explicitly referential questions can borrow context. Never search
    // unrelated older turns, generated answers, or other conversations.
    if (previous && !ranked.length && followUp(prompt))
      ranked.push(...this.rank(previous).slice(0, 3))
    // Greetings may use a short preference label. Require an explicit request
    // for general recall to keep unrelated private notes out of the prompt.
    const query = normalizeMemory(prompt).replace(/[.!?。]+$/u, '')
    if (!ranked.length && /^(?:hi|hello|hey|สวัสดี)$/u.test(query)) {
      const label = this.rank('preference').find(({ key }) =>
        /^(?:\p{L}+ )?preferences?$/u.test(key),
      )
      if (label) ranked.push(label)
    }
    const overview =
      /^(?:what do you remember(?: about me)?|what do you know about me|list (?:all )?(?:my )?(?:saved )?memories|จำอะไรเกี่ยวกับฉันได้บ้าง)$/u.test(
        query,
      )
    const seen = new Set<string>()
    const selected: Memory[] = []
    let remaining = budget - 2
    const add = ({ memory, key }: Entry) => {
      if (seen.has(key) || this.overridden(memory)) return
      const size = JSON.stringify(memory.text).length + (selected.length ? 1 : 0)
      if (size > remaining) return
      remaining -= size
      seen.add(key)
      selected.push(memory)
    }
    for (const item of Array.from(this.preferences).reverse()) {
      if (selected.length === 2) break
      add(item)
    }
    // An explicit request for a personal overview can use the whole budget.
    // Otherwise we leave any space after the matching notes empty.
    const candidates = overview ? Array.from(this.entries.values()).reverse() : ranked
    for (const item of candidates) {
      if (remaining < 4) break
      add(item)
    }
    return selected
  }
}
