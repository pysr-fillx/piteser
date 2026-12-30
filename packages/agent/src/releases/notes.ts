const section = /^#{1,6}\s+(Highlights|Changes|What's Changed|What’s Changed):?\s*$/i
const bullet = /^(?:[-*+•]|\d+[.)])\s+/
const internal =
  /\b(?:admin\w*|backend|frontend|infra(?:structure)?|internal|staging|rollback|rollout|migration|production|deploy(?:ment)?|credentials?|passwords?|secrets?|api[ _-]?keys?|access[ _-]?tokens?|refresh[ _-]?tokens?|bearer|webhooks?|CVE|GitHub|CloudWatch|provenance|workflow|commits?|incident|vulnerabilit\w*|instructions?|prompts?|ignore previous|system message)\b/i
const unsafe =
  /[@＠#＃<>{}\uFFFD`]|https?:|:\/\/|(?:\w+\.)+[a-z]{2,}\b|\b(?:0x)?[a-f\d]{7,}\b|[\w-]{32}|\b(?:TASK|ADR|FILLX|FX)-\d+|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/iu

export function suitable(text: string) {
  const plain = text.normalize('NFKC')
  return (
    /\p{L}/u.test(plain) &&
    !internal.test(plain) &&
    !unsafe.test(plain) &&
    !/\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:xox[a-z]-|gh[a-z]_|github_pat_|sk-)[\w-]{12,}|\btoken\s*[:=]/i.test(
      plain,
    )
  )
}

// Never use commit titles, operational sections or a partial bullet that
// drops a wrapped qualification. Older FillX notes open with plain prose.
export function highlights(body: string) {
  const lines = body.replace(/\r\n?/g, '\n').trim().split('\n')
  let start = lines.findIndex((line) => /^#{1,6}\s+Highlights:?\s*$/i.test(line))
  if (start === -1) start = lines.findIndex((line) => section.test(line))
  const items: string[] = []
  if (start >= 0) {
    const depth = lines[start]!.search(/\s/)
    let item = ''
    for (const raw of lines.slice(start + 1)) {
      const line = raw.trim()
      if (line.startsWith('#')) {
        const heading = /^(#+)\s+(App|Web|Mobile|Dashboard|Trading|Wallet|Desktop)$/i.exec(line)
        if (!heading || heading[1]!.length <= depth) break
        if (item) items.push(item)
        item = ''
        continue
      }
      if (bullet.test(line) || !line) {
        if (item) items.push(item)
        item = line.replace(bullet, '')
      } else if (item) item += ' ' + line
    }
    if (item) items.push(item)
  } else {
    const intro = lines
      .slice(lines[0]?.startsWith('# ') ? 1 : 0)
      .join('\n')
      .trim()
    for (const paragraph of intro.split(/\n\s*\n/).slice(0, 3)) {
      if (
        /^(?:#|Rollback|Included|Scope|Validation|Deployment|Target|Baseline|\||```)/i.test(
          paragraph,
        )
      )
        break
      const sentences = paragraph.replace(/\s+/gu, ' ').split(/(?<=[.!?])\s+/)
      items.push(...sentences)
    }
  }
  return items
    .map((item) =>
      item
        .replace(/\s*\[#\d+\]\(https:\/\/github\.com\/[^\s)]+\)\s*$/, '')
        .replace(/\s*(?:\(#\d+\)|by @[\w-]+ in https:\/\/github\.com\/\S+)\s*$/, '')
        .replace(/\*\*/g, '')
        .trim(),
    )
    .filter(
      (text) =>
        text.length <= 480 && suitable(text) && !/^(?:ci|chore|docs|refactor|test)\b/i.test(text),
    )
    .slice(0, 8)
}
