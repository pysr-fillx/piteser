import { useRef, useState, type RefObject } from 'react'
import {
  AtSign,
  Check,
  CornerUpLeft,
  MessagesSquare,
  Play,
  Reply,
  Send,
  UserRound,
  X,
} from 'lucide-react'
import { discussionKind, type DiscussionMessage } from '@piteser/core/discussion'
import { workAgents, type WorkAgentId } from '@piteser/core/participation'
import { closed } from '@piteser/core/work'
import type { WorkDetail } from '../../work-contract.ts'
import { Button } from '../components/ui/button.tsx'
import { Choice } from '../components/ui/controls.tsx'
import { AgentIcon, agentStatus, joinedForVersion } from './agents.tsx'
import { useSaveDiscussion } from './data.ts'
import { stamp } from './parts.tsx'
import { availableAgents } from './runs.tsx'

type Kind = DiscussionMessage['kind']
const labels: Record<Kind, string> = {
  note: 'Note',
  question: 'Question',
  proposal: 'Proposal',
  dependency: 'Dependency',
  blocker: 'Blocker',
  commitment: 'Commitment',
  disagreement: 'Disagreement',
}

const author = (message: DiscussionMessage) =>
  message.agentId ? workAgents[message.agentId].name : 'You'

function jump(id: number) {
  const message = document.getElementById('work-message-' + id)
  message?.focus({ preventScroll: true })
  message?.scrollIntoView({ block: 'center' })
}

// Ignore email addresses and partial handles. A typed mention and a picked
// suggestion produce the same command, even after the author edits the text.
const tokens = (text: string) => text.split(/((?<![\w@.+-])@[\w-]+)/g)

function MessageText({ message }: { message: DiscussionMessage }) {
  const parts = tokens(message.text)
  const mentions = message.mentions.map((id) => '@' + id)
  const extra = mentions.filter((tag) => !parts.some((part) => part.toLowerCase() === tag))
  return (
    <p className="work-entry-text">
      {extra.map((tag) => (
        <span className="work-mention" key={tag}>
          {tag}{' '}
        </span>
      ))}
      {parts.map((part, index) =>
        mentions.includes(part.toLowerCase()) ? (
          <span className="work-mention" key={index}>
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </p>
  )
}

function Composer({
  data,
  input,
  reply,
  clearReply,
}: {
  data: WorkDetail
  input: RefObject<HTMLTextAreaElement | null>
  reply: DiscussionMessage | undefined
  clearReply: () => void
}) {
  const { item, agents } = data
  const save = useSaveDiscussion()
  const [text, setText] = useState('')
  const [kind, setKind] = useState<Kind>('note')
  const [cursor, setCursor] = useState(0)
  const [index, setIndex] = useState(0)
  const words = tokens(text.toLowerCase())
  const mentioned = agents.filter((agent) => words.includes('@' + agent.id))
  const prefix = text
    .slice(0, cursor)
    .match(/(?<![\w@.+-])@([\w-]*)$/)?.[1]
    ?.toLowerCase()
  const suggestions =
    prefix === undefined
      ? []
      : agents.filter((a) => a.id.startsWith(prefix) || a.name.toLowerCase().includes(prefix))
  const selected = suggestions[index] ?? suggestions[0]

  function insert(id?: WorkAgentId) {
    const field = input.current
    if (!field) return
    const start = prefix === undefined ? field.selectionStart : cursor - prefix.length - 1
    const before = text.slice(0, start)
    const after = text.slice(field.selectionEnd)
    const tag = (before && !/\s$/.test(before) ? ' ' : '') + '@' + (id ? id + ' ' : '')
    const end = before.length + tag.length
    if (end + after.length > field.maxLength) return
    // Place the caret before the next keystroke, even on slow devices.
    field.setRangeText(tag, start, field.selectionEnd, 'end')
    setText(field.value)
    setIndex(0)
    setCursor(end)
    field.focus()
  }
  return (
    <form
      className="work-composer"
      onSubmit={(event) => {
        event.preventDefault()
        if (!text.trim() || save.isPending) return
        save.mutate(
          {
            action: 'post',
            id: item.id,
            version: item.version,
            text: text.trim(),
            kind,
            mentions: mentioned.map((a) => a.id),
            replyTo: reply?.id ?? null,
          },
          {
            onSuccess() {
              setText('')
              setKind('note')
              clearReply()
              requestAnimationFrame(() => input.current?.scrollIntoView({ block: 'center' }))
            },
          },
        )
      }}
    >
      {reply && (
        <div className="work-reply">
          <Reply size={14} />
          <span className="truncate">
            Replying to {author(reply)} · {reply.text}
          </span>
          <button
            type="button"
            aria-label="Cancel reply"
            onClick={clearReply}
            disabled={save.isPending}
          >
            <X size={15} />
          </button>
        </div>
      )}
      <textarea
        ref={input}
        aria-label="Discussion message"
        placeholder="Write a message or type @ to mention an agent…"
        maxLength={2000}
        rows={3}
        value={text}
        disabled={save.isPending}
        onChange={(event) => {
          setText(event.target.value)
          setCursor(event.target.selectionStart)
          setIndex(0)
        }}
        onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
        onKeyDown={(event) => {
          if (!selected || event.nativeEvent.isComposing) return
          if (event.key === 'Escape') setCursor(0)
          else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const next = event.key === 'ArrowDown' ? 1 : -1
            setIndex((index + next + suggestions.length) % suggestions.length)
          } else if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            insert(selected.id)
          }
        }}
      />
      {selected && (
        <div className="work-suggestions" aria-label="Mention an agent" role="group">
          {suggestions.map((agent) => (
            <button
              type="button"
              key={agent.id}
              aria-label={'Mention ' + agent.name}
              data-selected={agent === selected}
              disabled={save.isPending}
              onClick={() => insert(agent.id)}
            >
              <span className="work-mention">@{agent.id}</span>
              {agent.name}
              <span>{agentStatus(agent)}</span>
            </button>
          ))}
        </div>
      )}
      {mentioned.length > 0 && (
        <div className="work-mentions" aria-label="Mentioned agents">
          {mentioned.map((agent) => (
            <span className="agent-state" key={agent.id}>
              @{agent.id} · {agentStatus(agent)}
            </span>
          ))}
        </div>
      )}
      <div className="work-compose-actions">
        <Choice
          label="Message type"
          value={kind}
          choices={discussionKind.options.map((value) => ({ value, label: labels[value] }))}
          onChange={setKind}
        />
        <Button
          type="button"
          size="small"
          variant="ghost"
          aria-label="Mention agent"
          title="Mention agent"
          disabled={save.isPending}
          onClick={() => insert()}
        >
          <AtSign size={16} />
        </Button>
        <span className="grow" />
        {text.length > 1900 && <small>{2000 - text.length} left</small>}
        <Button
          type="submit"
          size="small"
          variant="solid"
          disabled={!text.trim() || save.isPending}
        >
          <Send size={14} />
          {save.isPending ? 'Posting…' : 'Post'}
        </Button>
      </div>
      {save.error && <p role="alert">{save.error.message}</p>}
    </form>
  )
}

export function WorkDiscussion({
  data,
  onReview,
}: {
  data: WorkDetail
  onReview: (message: DiscussionMessage) => void
}) {
  const { agents, item, discussion } = data
  const { messages, enabled, pending, failed, allSilent } = discussion
  const ended = closed(item.state.status)
  const joined = agents.filter((a) => joinedForVersion(a, item.version))
  const canDiscuss = joined.some((a) => !a.local)
  const canRun = availableAgents(data).length > 0
  const open = messages.filter((m) => m.kind !== 'note' && m.resolvedAt === null)
  const byId = new Map(messages.map((m) => [m.id, m]))
  const [reply, setReply] = useState<DiscussionMessage>()
  const input = useRef<HTMLTextAreaElement>(null)
  const save = useSaveDiscussion()
  const target = { id: item.id, version: item.version }
  return (
    <section aria-label="Work discussion">
      {!ended && (
        <div className="work-progress agent-summary">
          <strong>{joined.length} joined</strong>
          {joined.map((a) => (
            <span key={a.id}>{a.name}</span>
          ))}
          {enabled && canDiscuss && (
            <Button
              size="small"
              disabled={!!pending || save.isPending}
              onClick={() => save.mutate({ action: 'discuss', ...target })}
            >
              <MessagesSquare size={15} />
              Ask agents
            </Button>
          )}
        </div>
      )}
      <p role="status" className="work-byline">
        {ended
          ? 'Reopen this work to post a message.'
          : !enabled
            ? 'Agent replies are off. You can still post and mention the team.'
            : pending
              ? 'Agents are reviewing this discussion…'
              : !canDiscuss
                ? 'An AI agent needs to join this revision. Request a decision in Agents.'
                : allSilent
                  ? 'The joined agents reviewed this round and chose to stay silent.'
                  : 'Joined agents can read this discussion and decide when to reply.'}
      </p>
      {failed > 0 && (
        <p className="work-byline">
          {failed} agent {failed === 1 ? 'turn' : 'turns'} failed. Use Ask agents to retry.
        </p>
      )}
      {save.error && (
        <p role="alert" className="notice">
          {save.error.message}
        </p>
      )}
      {open.length > 0 && (
        <details className="work-topics">
          <summary>
            {open.length} open {open.length === 1 ? 'topic' : 'topics'}
          </summary>
          {open.map((m) => (
            <button key={m.id} onClick={() => jump(m.id)}>
              <span className="agent-state" data-state={m.kind}>
                {labels[m.kind]}
              </span>
              <span className="truncate">
                {author(m)} · {m.text}
              </span>
            </button>
          ))}
        </details>
      )}
      {!messages.length && (
        <div className="work-empty">
          <MessagesSquare size={19} />
          No messages yet
        </div>
      )}
      {messages.map((message) => {
        const parent = message.replyTo && byId.get(message.replyTo)
        const resolved = message.resolvedAt !== null
        return (
          <article
            key={message.id}
            id={'work-message-' + message.id}
            tabIndex={-1}
            className="work-entry"
          >
            {message.agentId ? (
              <AgentIcon id={message.agentId} />
            ) : (
              <span className="agent-icon human">
                <UserRound size={17} />
              </span>
            )}
            <div>
              <div className="agent-name">
                {author(message)}
                {message.kind !== 'note' && (
                  <span className="agent-state" data-state={resolved ? 'resolved' : message.kind}>
                    {labels[message.kind]}
                    {resolved && ' · Resolved'}
                  </span>
                )}
              </div>
              <div className="work-byline">
                {message.model && message.model + ' · '}v{message.workVersion} ·{' '}
                <time>{stamp(message.at)}</time>
              </div>
              {parent && (
                <button className="work-reply" onClick={() => jump(parent.id)}>
                  <CornerUpLeft size={13} />
                  <span className="truncate">
                    {author(parent)} · {parent.text}
                  </span>
                </button>
              )}
              <MessageText message={message} />
              {!ended && (
                <div className="work-entry-actions">
                  <button
                    onClick={() => {
                      setReply(message)
                      requestAnimationFrame(() => {
                        input.current?.focus()
                        input.current?.scrollIntoView({ block: 'center' })
                      })
                    }}
                  >
                    <Reply size={14} />
                    Reply
                  </button>
                  {message.kind !== 'note' && (
                    <button
                      disabled={save.isPending}
                      onClick={() =>
                        save.mutate({
                          action: resolved ? 'reopen' : 'resolve',
                          ...target,
                          messageId: message.id,
                        })
                      }
                    >
                      {!resolved && <Check size={14} />}
                      {resolved ? 'Reopen topic' : 'Resolve'}
                    </button>
                  )}
                  {canRun && (
                    <button onClick={() => onReview(message)}>
                      <Play size={12} />
                      Review run
                    </button>
                  )}
                </div>
              )}
            </div>
          </article>
        )
      })}
      {!ended && (
        <>
          <Composer
            data={data}
            input={input}
            reply={reply}
            clearReply={() => setReply(undefined)}
          />
          {enabled && <p className="work-byline">Visible to the AI team for this work.</p>}
        </>
      )}
    </section>
  )
}
