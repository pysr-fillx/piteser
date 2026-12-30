import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Download, Paperclip, Reply, Send, Sparkles, X } from 'lucide-react'
import { CreateWork } from './work.tsx'
import { AgentPanel } from './agent.tsx'
import type {
  Account,
  Delivery,
  DisplayMessage,
  Draft,
  Message,
  Room,
} from '@piteser/telegram/personal'
import { Button } from '../components/ui/button.tsx'
import { Panel } from '../components/ui/controls.tsx'
import { errorText, personal, request, type Target } from './api.ts'

type History = { messages: DisplayMessage[]; next?: string }

function date(time: number) {
  return new Date(time).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function Composer({
  writable,
  agent,
  target,
  reply,
  clearReply,
  refresh,
  sample,
}: {
  writable: boolean
  agent: { room: Extract<Room, { approved: true }>; messages: DisplayMessage[] } | undefined
  target: Target
  reply: Message | undefined
  clearReply: () => void
  refresh: () => void
  sample: boolean
}) {
  const [assist, setAssist] = useState(false)
  const [text, setText] = useState('')
  const [file, setFile] = useState<File>()
  const [preview, setPreview] = useState<Draft>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const picker = useRef<HTMLInputElement>(null)

  async function review() {
    if (busy || uncertain || (!text.trim() && !file)) return
    setBusy(true)
    setNotice('')
    try {
      const data = { ...target, text, ...(reply && { replyTo: reply.id }) }
      if (file) {
        const form = new FormData()
        for (const [name, value] of Object.entries(data)) form.set(name, value)
        form.set('file', file)
        setPreview(await personal<Draft>('/file-draft', form))
      } else setPreview(await personal<Draft>('/draft', data))
    } catch (error) {
      setNotice(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  async function decide(approve: boolean) {
    if (!preview || busy) return
    setBusy(true)
    function unknown() {
      setUncertain(true)
      setNotice('Delivery is uncertain. Check Telegram before composing another message.')
    }
    try {
      const result = await personal<Delivery | { status: 'denied' }>('/decide', {
        ...target,
        revision: preview.revision,
        approve,
      })
      if (!approve) return
      if (result.status === 'sent') {
        setText('')
        setFile(undefined)
        clearReply()
        setNotice(sample ? 'Simulated send complete.' : 'Sent.')
        refresh()
      } else if (result.status === 'unknown') unknown()
      else setNotice('Telegram did not send the message. Review it again before sending.')
    } catch (error) {
      if (approve) unknown()
      else setNotice(errorText(error))
    } finally {
      setBusy(false)
      setPreview(undefined)
    }
  }
  return (
    <div className="personal-compose">
      {notice && (
        <div role="status">
          {notice}
          {uncertain && (
            <Button
              variant="ghost"
              size="small"
              onClick={() => {
                setText('')
                setFile(undefined)
                clearReply()
                setUncertain(false)
                setNotice('')
              }}
            >
              Discard draft
            </Button>
          )}
        </div>
      )}
      {agent && (
        <div className="personal-assist-bar">
          <Button
            variant="ghost"
            size="small"
            disabled={busy || uncertain}
            onClick={() => setAssist(true)}
          >
            <Sparkles size={14} /> Ask agent
          </Button>
        </div>
      )}
      {assist && agent && (
        <AgentPanel
          {...agent}
          target={target}
          sample={sample}
          canDraft={writable && !file && !text && !reply}
          close={() => setAssist(false)}
          onDraft={(draft) => {
            setAssist(false)
            setNotice('')
            setText(draft.text)
            setPreview(draft)
          }}
        />
      )}
      {reply && (
        <div className="personal-quote">
          <Reply size={14} />
          <span className="truncate">
            <bdi>{reply.sender}</bdi> · <bdi>{reply.text || reply.attachment?.name}</bdi>
          </span>
          <Button variant="ghost" size="small" aria-label="Cancel reply" onClick={clearReply}>
            <X size={15} />
          </Button>
        </div>
      )}
      {file && (
        <div className="personal-quote">
          <Paperclip size={14} />
          <span className="truncate">{file.name}</span>
          <Button
            variant="ghost"
            size="small"
            aria-label="Remove attachment"
            onClick={() => setFile(undefined)}
          >
            <X size={15} />
          </Button>
        </div>
      )}
      {writable ? (
        <>
          {' '}
          <div className="personal-editor">
            <input
              ref={picker}
              hidden
              type="file"
              accept=".jpg,.jpeg,.png,.webp,.txt,.md,.markdown,.csv,.pdf"
              aria-label="Choose attachment"
              onChange={(e) => {
                const next = e.target.files?.[0]
                if (next) setFile(next)
                e.target.value = ''
              }}
            />
            <Button
              variant="ghost"
              size="icon"
              disabled={busy || uncertain}
              aria-label="Attach file"
              onClick={() => picker.current?.click()}
            >
              <Paperclip size={17} />
            </Button>
            <textarea
              value={text}
              disabled={busy || uncertain}
              rows={2}
              aria-label="Message"
              placeholder="Write a message…"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setText(e.target.value)}
            />
            <Button
              variant="solid"
              size="small"
              disabled={busy || uncertain || (!text.trim() && !file)}
              onClick={() => void review()}
            >
              Review
            </Button>
          </div>
          <small>
            {sample
              ? 'Simulated conversation · No messages leave this demo.'
              : 'Every send requires review on a paired device.'}
          </small>
        </>
      ) : (
        <small>Sending is disabled in chat permissions.</small>
      )}
      {preview && (
        <Panel title="Review message" onClose={() => void decide(false)}>
          <div className="personal-review">
            <p>
              From <bdi>{preview.account.name}</bdi> · <code>{preview.account.id}</code>
            </p>
            <p>
              To <bdi>{preview.room.name}</bdi> · <code>{preview.room.id}</code>
            </p>
            {preview.replyTo && (
              <blockquote>
                Replying to <bdi>{preview.replyTo.sender}</bdi> ·{' '}
                <bdi>{preview.replyTo.text || preview.replyTo.attachment?.name}</bdi>
              </blockquote>
            )}
            {preview.file && (
              <p>
                Attachment · <bdi>{preview.file.name}</bdi> · {preview.file.size.toLocaleString()}{' '}
                bytes
              </p>
            )}
            {preview.text && (
              <div className="personal-preview" dir="auto">
                {preview.text}
              </div>
            )}
            <small>
              {sample ? 'This send is simulated.' : 'Sends as your Telegram account.'} Review
              expires at {date(preview.expiresAt)}.
            </small>
            <div className="flex justify-end gap-2">
              <Button disabled={busy} onClick={() => void decide(false)}>
                Back to draft
              </Button>
              <Button variant="solid" disabled={busy} onClick={() => void decide(true)}>
                <Send size={14} />
                {sample ? 'Simulate send' : 'Confirm send'}
              </Button>
            </div>
          </div>
        </Panel>
      )}
    </div>
  )
}

export function Conversation({
  agents,
  room,
  account,
  sample,
  activity,
  reload,
}: {
  agents: boolean
  room: Extract<Room, { approved: true }>
  account: Account
  sample: boolean
  activity: string | undefined
  reload: number
}) {
  const target = { accountId: account.id, roomId: room.id }
  const [history, setHistory] = useState<History>()
  const [reply, setReply] = useState<Message>()
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [pending, setPending] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const anchor = useRef<number | undefined>(undefined)
  const generation = useRef(0)
  const opened = useRef(new Set<string>())
  useEffect(() => {
    const controller = new AbortController()
    generation.current++
    setPending(false)
    setError('')
    void personal<History>(
      '/messages',
      { accountId: account.id, roomId: room.id, accessVersion: room.accessVersion },
      controller.signal,
    ).then(
      (value) => {
        if (!controller.signal.aborted) {
          anchor.current = undefined
          setHistory(value)
        }
      },
      (err) => {
        if (!controller.signal.aborted) {
          setError(errorText(err))
          setHistory(undefined)
        }
      },
    )
    return () => {
      generation.current++
      controller.abort()
    }
  }, [account.id, room.id, room.accessVersion, refresh, activity, reload])

  async function earlier() {
    if (!history?.next || pending) return
    const version = generation.current
    setPending(true)
    try {
      const older = await personal<History>('/messages', { ...target, before: history.next })
      if (version !== generation.current) return
      anchor.current = list.current?.scrollHeight
      const known = new Set(history.messages.map((m) => m.id))
      setHistory({
        ...older,
        messages: [...older.messages.filter((m) => !known.has(m.id)), ...history.messages],
      })
    } catch (err) {
      if (version === generation.current) setError(errorText(err))
    } finally {
      if (version === generation.current) setPending(false)
    }
  }
  useLayoutEffect(() => {
    const node = list.current
    if (!node || !history) return
    node.scrollTop = node.scrollHeight - (anchor.current ?? 0)
  }, [history])

  // A history fetch is not a view. Only messages visible in the open chat
  // should result in a Telegram read receipt.
  useEffect(() => {
    const node = list.current
    if (!node || !history) return
    const controller = new AbortController()
    const observer = new IntersectionObserver(
      (entries) => {
        if (document.hidden || controller.signal.aborted) return
        const ids: string[] = []
        for (const item of entries) {
          const id = item.target.getAttribute('data-message')
          if (item.isIntersecting && id && !opened.current.has(id)) {
            opened.current.add(id)
            ids.push(id)
          }
        }
        for (let offset = 0; offset < ids.length; offset += 50) {
          const messageIds = ids.slice(offset, offset + 50)
          void personal(
            '/view',
            { accountId: account.id, roomId: room.id, messageIds },
            controller.signal,
          ).catch(() => {
            if (controller.signal.aborted) return
            for (const id of messageIds) opened.current.delete(id)
            setError('Could not mark visible messages as read. Refresh this chat.')
          })
        }
      },
      { root: node },
    )
    for (const el of node.querySelectorAll('[data-message]')) observer.observe(el)
    return () => {
      controller.abort()
      observer.disconnect()
    }
  }, [history, room.id, account.id])

  async function download(message: Message) {
    if (!message.attachment) return
    const version = generation.current
    try {
      const res = await request('/file', { ...target, messageId: message.id })
      const blob = await res.blob()
      if (version !== generation.current || document.hidden) return
      const link = document.createElement('a')
      link.download = message.attachment.name
      link.href = URL.createObjectURL(blob)
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    } catch (err) {
      if (version === generation.current) setError(errorText(err))
    }
  }

  return (
    <>
      {error && (
        <p className="op-error m-3" role="alert">
          {error}
        </p>
      )}
      <div className="personal-thread" ref={list} aria-label="Messages">
        {!history && !error && <p role="status">Loading messages…</p>}
        {history?.next && (
          <Button variant="ghost" size="small" disabled={pending} onClick={() => void earlier()}>
            Earlier messages
          </Button>
        )}
        {history && !history.messages.length && (
          <p className="text-muted text-center">No supported messages yet.</p>
        )}
        {history?.messages.map((message) => (
          <article key={message.id} data-message={message.id} data-outgoing={message.outgoing}>
            <div className="personal-meta">
              <strong dir="auto">{message.sender}</strong>
              <time>{date(message.createdAt)}</time>
              <CreateWork compact accountId={account.id} room={room} message={message} />
              {room.rules.write && (
                <button
                  aria-label={'Reply to ' + message.sender}
                  title="Reply"
                  onClick={() => setReply(message)}
                >
                  <Reply size={15} />
                </button>
              )}
            </div>
            {message.text && <p dir="auto">{message.text}</p>}
            {message.attachment && (
              <button className="personal-download" onClick={() => void download(message)}>
                <Download size={15} />
                <bdi>{message.attachment.name}</bdi>
              </button>
            )}
          </article>
        ))}
      </div>
      {history && (
        <Composer
          writable={room.rules.write}
          agent={agents && room.rules.context ? { room, messages: history.messages } : undefined}
          target={target}
          sample={sample}
          reply={reply}
          clearReply={() => setReply(undefined)}
          refresh={() => setRefresh((n) => n + 1)}
        />
      )}
    </>
  )
}
