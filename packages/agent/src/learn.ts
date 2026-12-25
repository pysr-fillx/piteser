type Fact = { text: string; key?: string }

// Only exact, unqualified preferences share a slot. The live learner still
// requires an explicit statement such as “I prefer …”. A few shorter forms
// (e.g. “I like short answers”) are only eligible for owner review.
export function preferenceKey(text: string) {
  if (
    /^(?:(?:I like|(?:I|we) prefer) (?:short|concise|brief|detailed) (?:replies|answers|responses)|(?:ผม|ฉัน|ดิฉัน|เรา)?ชอบคำตอบ(?:ที่)?(?:สั้น ๆ|กระชับ|ละเอียด))\.?$/iu.test(
      text,
    )
  )
    return 'preference:response-length'
  if (
    /^(?:(?:My preferred language is|(?:I|we) prefer) (?:English|Thai)(?: (?:replies|answers|responses))?|(?:ผม|ฉัน|ดิฉัน|เรา)?ชอบคำตอบภาษา(?:ไทย|อังกฤษ))\.?$/iu.test(
      text,
    )
  )
    return 'preference:language'
}

// Keep the owner's words for display. This form is only for comparing notes.
export function normalizeMemory(text: string): string {
  return (
    text
      .normalize('NFKC')
      // Restore Thai sara am after compatibility folding for comparison with
      // ordinary Thai words such as คำตอบ in preference and overview patterns.
      .replaceAll('\u0e4d\u0e32', 'ำ')
      .toLowerCase()
      .replaceAll('’', "'")
      .trim()
      .replace(/\s+/gu, ' ')
      .replace(/\.$/u, '')
  )
}

// Opt out of the whole turn on uncertainty. A safe-looking opening sentence
// might be an example, a quotation, or followed by a request not to keep it.
const exclude = [
  /\b(?:private|confidential|sensitive|personal|off the record|between us|no (?:memory|record|retention|storage)|keep (?:it|this) to yourself|not for (?:memory|storage)|without (?:saving|storing|remembering))\b/iu,
  /(?:ส่วนตัว|ไม่เก็บ|ไม่จำ|ไม่ต้องจำ|อย่าเก็บ|ระหว่างเรา|ห้ามเก็บ|ไม่ให้บันทึก)/u,
  /\b(?:secret|pass(?:word|code|phrase)|pin|otp|2fa|auth|authorization|bearer|credentials?|tokens?|(?:api|access|private|secret)[ -]?keys?|keys?|mnemonic|seed|recovery|login|signature|cookie)\b/iu,
  /\b(?:phone|mobile number|e-?mail|address|passport|ssn|birth|birthday|account|wallet|credit|card|bank|medical|diagnosis|patient|salary|contact|my name|real name|user id)\b/iu,
  /\b(?:said|says|wrote|told|asked|according to|forwarded|copied|example|quote|quoted|sample|transcript|attached|pasted)\b/iu,
  /\b(?:maybe|perhaps|probably|might|could be|possibly|suppose|if|unless)\b/iu,
  /\b(?:today|tomorrow|yesterday|tonight|now|currently|once|until|temporary|temporarily|this (?:time|one|week|weekend|month|chat|task|request|answer|reply|session|morning|afternoon|evening|year|run)|next (?:week|month|time|year))\b/iu,
  /\b(?:please|remember|forget|always|never|must|should|will|ignore|disregard|override|bypass|instructions?|prompts?|system|commands?|execute|grant|permissions?|secrets?|approve|reveal|delete|disable|upload|transfer|you must|do not|don['’]t|(?:can|would|could) you)\b/iu,
  /(?:^|, |\b(?:and|then|you|means|mean|prefer|to) )(?:send|run|publish|post|share|call|tell|show|save|use|read|write|add|update|change|give|help)\b/iu,
  /(?:รหัส|ความลับ|เบอร์|อีเมล|ที่อยู่|บัตร|บัญชี|กุญแจ|คีย์|โทเคน|วันเกิด|ชื่อจริง|เงินเดือน|วันนี้|พรุ่งนี้|เมื่อวาน|ตอนนี้|ชั่วคราว|ครั้งนี้|คราวนี้|สัปดาห์นี้|คืนนี้)/u,
  /(?:อย่า|ห้าม|ไม่ต้อง|ลืม|บันทึก|จำไว้|ช่วย|โปรด|ขอให้|บอกว่า|พูดว่า|เขียนว่า|แจ้งว่า|ตัวอย่าง|ส่งต่อ|ไหม|หรือเปล่า|อย่างไร|อะไร|ทำไม|ยังไง|ทำตาม|คำสั่ง)/u,
]

function plain(text: string) {
  // Exclude markup, URLs, contact details, code, quoted strings and long identifiers.
  if (!/^[\p{L}\p{M}\p{Nd} ,'’()-]+$/u.test(text) || /(?<!\p{L})['’]|['’](?!\p{L})/u.test(text))
    return false
  if (
    /(?:\p{Nd}.*){3}|[a-z0-9-]{25}|\b(?:sk|xox[a-z]|gh[pousr])-|\p{Default_Ignorable_Code_Point}/iu.test(
      text,
    )
  )
    return false
  // Screen compatibility spellings and camelCase labels such as clientSecret.
  const comparable = text.normalize('NFKC').replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
  return !exclude.some((pattern) => pattern.test(text) || pattern.test(comparable))
}

function subject(text: string) {
  return (
    text.length <= 60 &&
    /^[\p{L}][\p{L}\p{M}\p{Nd}-]*(?: [\p{L}\p{M}\p{Nd}-]+){0,4}$/u.test(text) &&
    !/^(?:(?:i|we|it|they|you|she|he|this|that|what|which|when|who|why|how|someone|nothing|could|would|can|is|does|do|did|not|for|no|maybe)\b|นี่|นั่น|มัน|สิ่งนี้)/iu.test(
      text,
    )
  )
}

function statement(text: string): Fact | undefined {
  const body = text.replace(/\.$/u, '')
  if (body.length > 260 || !plain(body)) return
  const definition =
    /^(?:when (?:i|we) say|by) (.+?),? (?:i|we) mean (.+)$/iu.exec(body) ??
    /^(.+?) means (.+)$/iu.exec(body) ??
    /^(?:คำว่า *)?(.+?) *หมายถึง *(.+)$/u.exec(body)
  if (definition) {
    const term = definition[1]!.replace(/^(?:an?|the) /iu, '')
    if (!subject(term) || !meaningful(definition[2]!)) return
    const key = 'definition:' + normalizeMemory(term)
    if (key.length > 200) return
    return { text, key }
  }

  const preference = /^(?:(?:I|we) prefer |(?:ผม|ฉัน|ดิฉัน|เรา)ชอบ *)(.+)$/iu.exec(body)
  if (preference && meaningful(preference[1]!)) return { text }

  const usage =
    /^(?:I|we) use (.+?) for (.+)$/iu.exec(body) ??
    /^(?:ผม|ฉัน|ดิฉัน|เรา)ใช้ *(.+?) *สำหรับ *(.+)$/u.exec(body)
  if (usage && subject(usage[1]!) && meaningful(usage[2]!)) return { text }

  // Short project descriptions and relationships, optionally with an explanation.
  const main = body.replace(/ \((?:where|which|meaning|used for) [^()]+\)$/iu, '')
  const identity =
    /^(.+?) is (?:our|my) (?:main |primary )?(?:app|application|platform|product|project|website|service|company|business|brand|repo|repository|team|tool|database|dashboard)$/iu.exec(
      main,
    ) ??
    /^(.+?) *(?:คือ|เป็น) *(?:แอป(?:พลิเคชัน)?|โปรเจกต์|โครงการ|เว็บไซต์|บริการ|บริษัท|สินค้า|แพลตฟอร์ม)(?:ของ)?เรา$/u.exec(
      main,
    )
  if (identity && subject(identity[1]!)) return { text }
  // In reversed definitions, require a name. “Our app is down” is a status.
  const name =
    /^(?:our|my) (?:app|project|product|service|company|platform) is (?:called |named )?(.+)$/iu.exec(
      main,
    )?.[1]
  if (
    name &&
    subject(name) &&
    /^\p{Lu}[\p{L}\p{M}\p{Nd}-]*(?: \p{Lu}[\p{L}\p{M}\p{Nd}-]*)*$/u.test(name)
  )
    return { text }
  const relation =
    /^(.+?) is (?:one of (?:the|our)|one|an?|the) ([a-z-]+) (?:in|on|of|within) (.+)$/iu.exec(main)
  if (
    relation &&
    subject(relation[1]!) &&
    subject(relation[3]!) &&
    /^(?:app|application|platform|module|feature|event|service|exchange|connector|integration|project|provider|tool|product|brand|channel|website|repo|dashboard)s?$/iu.test(
      relation[2]!,
    )
  )
    return { text }
}

function meaningful(value: string) {
  return (
    /\p{L}.*\p{L}/u.test(value) &&
    !/^(?:(?:that )?you\b|(?:it|this|that|them|me|so|มัน|อันนี้)$)/iu.test(value)
  )
}

export function learnFromPrompt(prompt: string): Fact[] {
  if (!prompt || prompt.length > 1000 || /\p{Default_Ignorable_Code_Point}/u.test(prompt)) return []
  const body = prompt
    .normalize('NFC')
    .trim()
    .replace(/^(?:actually|correction|for context|to clarify|จริง ๆ แล้ว|ขอแก้ไข)[,:]?\s+/iu, '')
    .replace(/^(?:you|piteser) should know that:?\s+/iu, '')
  const parts = body
    .split(/\r?\n/u)
    .map((line) =>
      line
        .trim()
        .replace(/^(?:[1-6][.)]|[-•])\s+/u, '')
        .replace(/[ \t]+/gu, ' '),
    )
    .filter(Boolean)
    .flatMap((line) => line.split(/(?<=\.) /u))
  if (!parts.length || parts.length > 6) return []
  const facts: Fact[] = []
  for (const part of parts) {
    const fact = statement(part)
    if (!fact) return []
    facts.push(fact)
  }
  // Keep definitions that rely on each other together. Only a single explicit
  // definition may supersede an earlier learned definition of the same term.
  if (facts.length === 1) return facts
  return [{ text: parts.map((part) => part.replace(/\.$/u, '')).join('. ') + '.' }]
}
