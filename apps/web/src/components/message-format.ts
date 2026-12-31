import { parse, type MrkdwnNode } from '@nkootstra/block-kit/mrkdwn'
import type { TextEntity } from '@piteser/core'
import shortcodes from 'emojibase-data/en/shortcodes/iamcal.json' with { type: 'json' }
import type { Receipt, Snapshot } from '../../contract.ts'

export type Names = Snapshot['sample'] | undefined
export type Block = { type: 'pre'; value: string } | { type: 'quote'; children: Part[] }
export type Part =
  | Block
  | { type: 'text' | 'code' | 'emoji'; value: string }
  | {
      type: Exclude<TextEntity['type'], 'code' | Block['type']>
      children: Part[]
      url?: string | undefined
      title?: string | undefined
    }

const text = (value: string): Part => ({ type: 'text', value })

// Slack uses iamcal names and aliases. Single symbols such as :warning: need
// the emoji presentation selector; joined sequences already include their own.
const emoji = new Map<string, string>()
for (const [hex, names] of Object.entries(shortcodes)) {
  let glyph = String.fromCodePoint(...hex.split('-').map((code) => parseInt(code, 16)))
  if (!hex.includes('-') && !/\p{Emoji_Presentation}/u.test(glyph)) glyph += '\uFE0F'
  for (const name of Array.isArray(names) ? names : [names]) emoji.set(name, glyph)
}

// Slack stores provider markup. Let the parser distinguish escaped references
// from actual tags, and use literal values for code and unknown emoji.
export function slackParts(
  message: Pick<Receipt, 'text'> & Partial<Pick<Receipt, 'profiles' | 'kind'>>,
  sample: Names,
) {
  const names = new Map(message.profiles?.map((p) => [p.id, p.username || p.name]))
  // Older journals have no profiles. The router requires an exact tag for our
  // app on every mention, so a single distinct user tag is unambiguous.
  if (message.kind === 'mention') {
    const tags = new Set(message.text.match(/<@[UW][A-Z0-9]+>/g))
    const [tag] = tags
    const id = tag?.slice(2, -1)
    if (tags.size === 1 && id && !names.has(id)) names.set(id, 'Piteser')
  }

  function part(node: MrkdwnNode): Part {
    switch (node.type) {
      case 'text':
      case 'code':
        return { type: node.type, value: node.value }
      case 'preformatted':
        return { type: 'pre', value: node.value }
      case 'user':
      case 'usergroup':
      case 'channel': {
        const prefix = node.type === 'channel' ? '#' : '@'
        const known =
          sample && Object.hasOwn(sample, node.id) ? sample[node.id] : names.get(node.id)
        const label = prefix + (known || node.label || node.id).replace(/^[@#]/, '')
        return { type: 'tag', title: node.id, children: [text(label)] }
      }
      case 'broadcast':
        return { type: 'tag', children: [text('@' + node.range)] }
      case 'date':
        return text(node.fallback || node.format)
      case 'emoji': {
        let value = emoji.get(node.name)!
        if (node.skinTone) {
          // Apply the tone to the first person or hand, before any joiners.
          const tone = emoji.get('skin-tone-' + node.skinTone)!
          value = value.replace(/^(\p{Emoji_Modifier_Base})\uFE0F?/u, '$1' + tone)
        }
        return { type: 'emoji', value }
      }
      case 'link':
        return {
          type: 'link',
          url: node.url,
          children: node.children?.map(part) ?? [text(node.url)],
        }
      default:
        return { type: node.type, children: node.children.map(part) }
    }
  }
  return parse(message.text.replaceAll('\r\n', '\n'), {
    verbatim: true,
    isEmoji: (name) => emoji.has(name),
  }).children.map(part)
}

export function plain(node: Part): string {
  if (node.type === 'pre') return '\n' + node.value + '\n'
  if ('value' in node) return node.value
  if (node.type === 'spoiler') return '••••'
  const value = node.children.map(plain).join('')
  return node.type === 'quote' ? '\n' + value + '\n' : value
}

export function slackTitle(message: Receipt, sample: Names) {
  return slackParts(message, sample).map(plain).join('').trim()
}

// Only prose needs translation. Keep the display values for code, mentions and
// URLs here so a translation can never change them or introduce a new link.
export function translationText(parts: Part[]) {
  const literals: string[] = []
  const protect = (value: string) => '⟦' + literals.push(value) + '⟧'
  function prose(part: Part): string {
    if (part.type === 'text')
      return part.value.replace(/https?:\/\/[^\s<>]+|⟦\d+⟧|:[\w+-]+:/gi, protect)
    if (
      part.type === 'link' &&
      part.url &&
      (plain(part) === part.url || part.url === 'mailto:' + plain(part))
    )
      return protect(plain(part))
    if (part.type === 'quote') return '\n' + part.children.map(prose).join('') + '\n'
    if ('children' in part && part.type !== 'tag') return part.children.map(prose).join('')
    return protect(plain(part))
  }
  // Models sometimes omit the addressee or closing emoji. Keep these outside
  // the sentence and attach them locally, including when names load later.
  const space = (p: Part) => p.type === 'text' && !p.value.trim()
  let start = 0
  let end = parts.length
  while (start < end) {
    const p = parts[start]!
    if (p.type !== 'tag' && p.type !== 'emoji' && !space(p)) break
    start++
  }
  while (end > start) {
    const p = parts[end - 1]!
    if (p.type !== 'emoji' && !space(p)) break
    end--
  }
  const prefix = parts.slice(0, start).map(plain).join('').trim()
  const suffix = parts.slice(end).map(plain).join('').trim()
  const text = parts.slice(start, end).map(prose).join('').trim()
  return {
    text,
    restore(translation: string) {
      const used = new Set<number>()
      let valid = true
      const result = translation.replace(/⟦(\d+)⟧/g, (_, id: string) => {
        const index = Number(id) - 1
        if (used.has(index) || literals[index] === undefined) {
          valid = false
          return ''
        }
        used.add(index)
        return literals[index]
      })
      if (!valid || used.size !== literals.length) return
      return [prefix, result, suffix].filter(Boolean).join(' ')
    },
  }
}

// Telegram has already removed formatting delimiters. Keep UTF-16 offsets
// relative to the untrimmed text or caption, including leading emoji.
export function telegramParts({ text: source, entities }: Receipt) {
  if (!entities?.length) return [text(source)]
  const order = (type: TextEntity['type']) => (type === 'quote' ? 0 : type === 'spoiler' ? 1 : 2)
  const ranges = entities.toSorted(
    (a, b) => a.offset - b.offset || b.length - a.length || order(a.type) - order(b.type),
  )
  let index = 0
  function parts(start: number, end: number): Part[] {
    const result: Part[] = []
    let cursor = start
    while (index < ranges.length && ranges[index]!.offset < end) {
      const { offset, length, type, url } = ranges[index++]!
      const until = offset + length
      if (offset < cursor || until > end) continue
      if (offset > cursor) result.push(text(source.slice(cursor, offset)))
      if (type === 'code' || type === 'pre')
        result.push({ type, value: source.slice(offset, until) })
      else result.push({ type, children: parts(offset, until), ...(url && { url }) })
      cursor = until
    }
    if (cursor < end) result.push(text(source.slice(cursor, end)))
    return result
  }
  return parts(0, source.length)
}
