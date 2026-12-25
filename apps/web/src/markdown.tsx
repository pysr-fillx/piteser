import { createContext, memo, useContext } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remend from 'remend'
import { CopyButton } from './copy-button.tsx'

const Streaming = createContext(false)

const components: Components = {
  a: function Link({ href, children }) {
    const streaming = useContext(Streaming)
    // In particular, a half-written autolink can look like a complete URL.
    if (streaming || !href?.startsWith('https://') || !URL.canParse(href)) return <>{children}</>
    return (
      <a href={href} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    )
  },
  img: ({ alt }) => <span>{alt}</span>,
  table: ({ children }) => (
    <div className="answer-table">
      <table>{children}</table>
    </div>
  ),
  pre: function Snippet({ children, node }) {
    const streaming = useContext(Streaming)
    const code = node?.children[0]
    const source = code?.type === 'element' ? code.children[0] : undefined
    if (source?.type !== 'text' || code?.type !== 'element') return <pre>{children}</pre>
    const classes = code.properties.className
    const language = Array.isArray(classes) ? String(classes[0]).replace(/^language-/, '') : ''
    return (
      <div className="answer-snippet">
        <div className="flex items-center justify-between gap-2 pl-3 text-xs text-muted-foreground">
          <span className="truncate font-medium">{language || 'Text'}</span>
          <CopyButton
            label="Copy code"
            text={source.value.replace(/\n$/, '')}
            disabled={streaming}
          />
        </div>
        <pre>{children}</pre>
      </div>
    )
  },
}

export default memo(function Answer({
  text,
  streaming = false,
  preview = false,
}: {
  text: string
  streaming?: boolean
  preview?: boolean
}) {
  if (preview)
    return (
      <Markdown
        remarkPlugins={[remarkGfm]}
        allowedElements={['strong', 'em', 'code', 'del']}
        unwrapDisallowed
        skipHtml
      >
        {text}
      </Markdown>
    )
  return (
    <Streaming.Provider value={streaming}>
      <Markdown remarkPlugins={[remarkGfm]} components={components}>
        {streaming ? remend(text, { linkMode: 'text-only' }) : text}
      </Markdown>
    </Streaming.Provider>
  )
})
