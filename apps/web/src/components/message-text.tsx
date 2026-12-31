import { Fragment, useState, type ReactNode } from 'react'
import type { Receipt } from '../../contract.ts'
import { SlackTranslation } from './slack-translation.tsx'
import {
  plain,
  slackParts,
  telegramParts,
  type Names,
  type Block,
  type Part,
} from './message-format.ts'

type Paragraph = { type: 'paragraph'; children: Part[]; icon?: string }
type List = { type: 'ul' | 'ol'; items: { number: number | undefined; children: Part[] }[] }

// When the opening line is just an emoji and a bold heading, align wrapped
// lines and the rest of the paragraph with the heading.
function paragraph(line: Part[]): Paragraph {
  const [icon, space, heading] = line
  if (
    line.length === 3 &&
    icon?.type === 'emoji' &&
    space?.type === 'text' &&
    space.value === ' ' &&
    heading?.type === 'bold'
  )
    return { type: 'paragraph', icon: icon.value, children: [heading] }
  return { type: 'paragraph', children: line }
}

// Both sources use ordinary text for lists. Only consider markers at
// the start of a line of prose, never inside a quote or a code block.
function layout(nodes: Part[]) {
  const blocks: (Paragraph | List | Block)[] = []
  let group: Paragraph | List | undefined
  let line: Part[] = []
  function endLine() {
    const first = line[0]
    if (!first) {
      group = undefined
      return
    }
    const marker = first.type === 'text' && /^(?:[•*-]|(\d{1,4})[.)])[ \t]+/.exec(first.value)
    if (marker) {
      const type = marker[1] ? 'ol' : 'ul'
      if (group?.type !== type) {
        group = { type, items: [] }
        blocks.push(group)
      }
      line[0] = { type: 'text', value: first.value.slice(marker[0].length) }
      group.items.push({ number: marker[1] ? Number(marker[1]) : undefined, children: line })
    } else if (group?.type === 'paragraph') {
      group.children.push({ type: 'text', value: '\n' }, ...line)
    } else {
      group = paragraph(line)
      blocks.push(group)
    }
    line = []
  }
  for (const node of nodes) {
    if (node.type === 'quote' || node.type === 'pre') {
      endLine()
      group = undefined
      blocks.push(node)
    } else if (node.type === 'text') {
      for (const [i, value] of node.value.split('\n').entries()) {
        if (i) endLine()
        if (value) line.push({ type: 'text', value })
      }
    } else line.push(node)
  }
  endLine()
  return blocks
}

const styles = { bold: 'strong', italic: 'em', strike: 's', underline: 'u' } as const

function interactive(node: Part): boolean {
  return (
    node.type === 'link' ||
    node.type === 'spoiler' ||
    ('children' in node && node.children.some(interactive))
  )
}

function Spoiler({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState(false)
  if (shown) return children
  return (
    <button type="button" className="spoiler" onClick={() => setShown(true)}>
      Reveal spoiler
    </button>
  )
}

export function Content({
  message,
  sample,
  view = 'preview',
}: {
  message:
    | Receipt
    | { source: 'slack'; text: string; seq: string; translationKey?: string | undefined }
  sample: Names
  view?: 'preview' | 'conversation' | 'detail'
}) {
  const detail = view === 'detail'
  if (message.source !== 'slack' && message.source !== 'telegram')
    return detail ? <p>{message.text}</p> : message.text
  const children = message.source === 'slack' ? slackParts(message, sample) : telegramParts(message)
  function inline(node: Part, key: number): ReactNode {
    switch (node.type) {
      case 'bold':
      case 'italic':
      case 'underline':
      case 'strike': {
        const Style = styles[node.type]
        return <Style key={key}>{node.children.map(inline)}</Style>
      }
      case 'code': {
        // Keep short identifiers together. Long paths can wrap at slashes
        // without adding spaces or invisible characters to the copied code.
        if (view === 'preview') return <code key={key}>{node.value}</code>
        if (node.value.length <= 24)
          return (
            <code key={key} className="message-token">
              {node.value}
            </code>
          )
        return (
          <code key={key}>
            {node.value.split(/(?=\/[^/\s])/).map((part, i) => (
              <Fragment key={i}>
                {i > 0 && <wbr />}
                {part}
              </Fragment>
            ))}
          </code>
        )
      }
      case 'tag':
        return (
          <span key={key} className="tag" title={node.title}>
            {node.children.map(inline)}
          </span>
        )
      case 'spoiler':
        return detail ? <Spoiler key={key}>{node.children.map(inline)}</Spoiler> : plain(node)
      case 'link': {
        // Rows are already buttons. No remote content loads on display.
        const { url } = node
        if (
          !detail ||
          !url ||
          !/^(https?:\/\/|mailto:)/i.test(url) ||
          !URL.canParse(url) ||
          node.children.some(interactive)
        )
          return <Fragment key={key}>{node.children.map(inline)}</Fragment>
        return (
          <a key={key} href={url} title={url} target="_blank" rel="noopener noreferrer">
            {node.children.map(inline)}
          </a>
        )
      }
      default:
        return plain(node)
    }
  }
  const translation = message.source === 'slack' && message.translationKey && (
    <SlackTranslation
      key={message.translationKey}
      access={message.translationKey}
      parts={children}
    />
  )
  if (view === 'preview') {
    if (!translation) return children.map(inline)
    return (
      <>
        <span className="translation-original">{children.map(inline)}</span>
        {translation}
      </>
    )
  }

  // Use phrasing content in the conversation button and native blocks in details.
  const Body = detail ? 'div' : 'span'
  const original = (
    <Body key={message.seq} className="message-text">
      {layout(children).map((block, i) => {
        if (block.type === 'pre') {
          const Pre = detail ? 'pre' : 'span'
          return (
            <Pre key={i} className="message-pre">
              <code>{block.value}</code>
            </Pre>
          )
        }
        if (block.type === 'paragraph' || block.type === 'quote') {
          const Text = !detail ? 'span' : block.type === 'quote' ? 'blockquote' : 'p'
          if (block.type === 'paragraph' && block.icon)
            return (
              <Text key={i} className="message-section">
                <span>{block.icon} </span>
                <span>{block.children.map(inline)}</span>
              </Text>
            )
          return (
            <Text key={i} className={block.type === 'quote' ? 'message-quote' : undefined}>
              {block.children.map(inline)}
            </Text>
          )
        }
        const List = detail ? block.type : 'span'
        const Item = detail ? 'li' : 'span'
        return (
          <List key={i} className="message-list">
            {block.items.map((item, j) => (
              <Item key={j} value={detail ? item.number : undefined}>
                {detail ? (
                  item.children.map(inline)
                ) : (
                  <>
                    <span>{item.number === undefined ? '•' : item.number + '.'}</span>
                    <span>{item.children.map(inline)}</span>
                  </>
                )}
              </Item>
            ))}
          </List>
        )
      })}
    </Body>
  )
  return (
    <>
      {original}
      {translation}
    </>
  )
}
