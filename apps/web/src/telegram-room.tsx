import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  BookOpen,
  ChartNoAxesColumn,
  Check,
  ChevronRight,
  LockKeyhole,
  RefreshCw,
  Reply,
  Send,
  X,
} from 'lucide-react'
import { Button, cn } from '@piteser/ui'
import {
  telegram,
  uncertain,
  type Account,
  type Counts,
  type History,
  type Message,
  type Preview,
  type Room,
  type Target,
} from './telegram-api.ts'
import { GuideEditor, GuideSummary, RoomCounts, useOwnerGuide } from './telegram-writing.tsx'
import { DownloadFile, FileButton, FileReview, SelectedFiles, useFiles } from './attachments.tsx'
import { matchesReview } from './file-transfer.ts'

function Messages({
  visible,
  history,
  target,
  signal,
  fail,
  respond,
  load,
  older,
  noticed,
}: {
  visible: boolean
  noticed: Set<string>
  history: History
  target: Target
  signal: AbortSignal
  fail: (error: unknown) => void
  respond: (message: Message) => void
  load: (before?: string) => void
  older: boolean
}) {
  const list = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  useLayoutEffect(() => {
    const node = list.current
    if (!node || !visible) return
    // Grant notifications can temporarily hide the room while the first page
    // arrives. Position it before observing which messages were actually seen.
    const position = () => {
      if (atEnd.current) node.scrollTop = node.scrollHeight
    }
    position()
    // Preserve the latest reply when the keyboard or writing guide opens,
    // but leave earlier messages alone while the owner reads them.
    const resize = new ResizeObserver(position)
    resize.observe(node)
    return () => resize.disconnect()
  }, [history, visible])
  useEffect(() => {
    const node = list.current
    if (!node || !visible) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (signal.aborted || document.hidden || !node.clientHeight) return
        const ids: string[] = []
        for (const entry of entries) {
          const id = entry.target.getAttribute('data-message')
          if (!id || !entry.isIntersecting || entry.intersectionRect.height <= 0 || noticed.has(id))
            continue
          noticed.add(id)
          ids.push(id)
        }
        for (let i = 0; i < ids.length; i += 50)
          void telegram.seen(signal, target, ids.slice(i, i + 50)).catch(fail)
      },
      { root: node },
    )
    for (const item of node.querySelectorAll('[data-message]')) observer.observe(item)
    return () => observer.disconnect()
  }, [history, signal, target, fail, noticed, visible])
  return (
    <div
      className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-3"
      ref={list}
      onScroll={({ currentTarget: node }) => {
        if (visible && node.clientHeight)
          atEnd.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24
      }}
      aria-label="Telegram messages"
      role="region"
    >
      {history.next && (
        <Button variant="ghost" className="h-11 w-full" onClick={() => load(history.next)}>
          Older messages
        </Button>
      )}
      {history.messages.length === 0 && (
        <p className="p-4 text-center text-sm text-muted-foreground">
          No supported messages on this page.
        </p>
      )}
      {history.messages.map((message) => (
        <div
          key={message.id}
          className={cn('flex items-end gap-1', message.outgoing && 'flex-row-reverse')}
        >
          <div
            data-message={message.id}
            className={cn(
              'min-w-0 max-w-[83%] rounded-2xl px-3 py-2',
              message.outgoing ? 'rounded-br-md bg-sky-500/10' : 'rounded-bl-md bg-secondary',
            )}
          >
            <div className="mb-1 flex flex-wrap items-center justify-between gap-x-3 text-xs text-muted-foreground">
              <span className="font-semibold">{message.outgoing ? 'You' : message.sender}</span>
              <time dateTime={new Date(message.createdAt).toISOString()}>
                {new Date(message.createdAt).toLocaleString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                })}
              </time>
            </div>
            {message.attachment && (
              <DownloadFile
                file={message.attachment}
                download={() => {
                  if (message.attachment)
                    void telegram
                      .download(signal, target, message.id, message.attachment)
                      .catch(fail)
                }}
              />
            )}
            {message.text && (
              <p dir="auto" className="text-[15px] leading-relaxed whitespace-pre-wrap">
                {message.text}
              </p>
            )}
          </div>
          <Button
            size="icon"
            variant="ghost"
            className="text-muted-foreground"
            aria-label={'Reply to ' + message.sender + ' · ' + message.id}
            onClick={() => respond(message)}
          >
            <Reply />
          </Button>
        </div>
      ))}
      {older && (
        <Button className="h-11 w-full" variant="outline" onClick={() => load()}>
          Latest messages
        </Button>
      )}
    </div>
  )
}

function Samples({
  messages,
  compute,
  busy,
  done,
}: {
  messages: Message[]
  compute: (ids: string[]) => Promise<Counts | undefined>
  busy: boolean
  done: () => void
}) {
  const [selected, select] = useState<string[]>([])
  const [original, confirm] = useState(false)
  const [result, show] = useState<Counts>()
  const eligible = messages.filter((message) => message.outgoing && message.eligible)
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-3 text-sm leading-relaxed">
      {result ? (
        <RoomCounts counts={result} />
      ) : (
        <>
          <p>
            Choose up to 50 messages you wrote on this page. Scribe counts them locally. These
            messages never enter AI requests or your writing guide.
          </p>
          {eligible.length === 0 && (
            <p className="rounded-xl bg-secondary p-3">
              No eligible messages here. Only your own original text can be selected.
            </p>
          )}
          {eligible.map((message, index) => (
            <label
              key={message.id}
              className="flex cursor-pointer items-start gap-3 rounded-xl border p-3"
            >
              <input
                type="checkbox"
                className="mt-0.5 size-5 shrink-0"
                checked={selected.includes(message.id)}
                aria-label={'Include message ' + (index + 1)}
                disabled={busy || (selected.length >= 50 && !selected.includes(message.id))}
                onChange={(e) => {
                  select(
                    e.target.checked
                      ? [...selected, message.id]
                      : selected.filter((id) => id !== message.id),
                  )
                  confirm(false)
                }}
              />
              <span dir="auto" className="min-w-0 whitespace-pre-wrap">
                {message.text}
              </span>
            </label>
          ))}
          {!!eligible.length && (
            <>
              <label className="flex cursor-pointer items-start gap-3 py-1">
                <input
                  type="checkbox"
                  className="mt-0.5 size-5 shrink-0"
                  checked={original}
                  disabled={!selected.length || busy}
                  onChange={(e) => confirm(e.target.checked)}
                />
                I wrote the selected messages myself. They contain no copied or forwarded text.
              </label>
              <Button
                className="h-11 w-full"
                disabled={!selected.length || !original || busy}
                onClick={async () => show(await compute(selected))}
              >
                Calculate counts
              </Button>
            </>
          )}
        </>
      )}
      <Button className="h-11 w-full" variant="outline" onClick={done}>
        Back to composer
      </Button>
    </div>
  )
}

function Review({
  preview,
  file,
  decide,
  busy,
}: {
  preview: Preview
  file: File | undefined
  decide: (action: 'send' | 'edit' | 'cancel') => void
  busy: boolean
}) {
  const [expired, expire] = useState(() => Date.now() >= preview.expiresAt)
  useEffect(() => {
    const timer = setTimeout(() => expire(true), Math.max(0, preview.expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [preview])
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-4 text-sm leading-relaxed">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
        <dt className="text-muted-foreground">From</dt>
        <dd>
          <strong>{preview.account.name}</strong> · {preview.account.id}
        </dd>
        <dt className="text-muted-foreground">To</dt>
        <dd>
          <strong>{preview.room.name}</strong> · {preview.room.id}
        </dd>
      </dl>
      {preview.replyTo && (
        <section className="border-l-2 border-sky-500 pl-3">
          <h3 className="font-semibold">Reply to {preview.replyTo.sender}</h3>
          {preview.replyTo.attachment && (
            <p className="break-all">{preview.replyTo.attachment.name}</p>
          )}
          <p dir="auto" className="whitespace-pre-wrap text-muted-foreground">
            {preview.replyTo.text}
          </p>
        </section>
      )}
      {preview.file && file && <FileReview file={preview.file} source={file} />}
      {preview.text && (
        <section>
          <h3 className="mb-2 font-semibold">Message to send</h3>
          <p dir="auto" className="rounded-2xl bg-secondary p-4 text-base whitespace-pre-wrap">
            {preview.text}
          </p>
        </section>
      )}
      <p role="status" className="text-muted-foreground">
        {expired
          ? 'This review has expired. Start a new review before sending.'
          : 'This sends one message from your personal Telegram account. Review expires at ' +
            new Date(preview.expiresAt).toLocaleTimeString() +
            '.'}
      </p>
      <Button
        className="h-12 w-full bg-sky-700 text-white hover:bg-sky-800"
        disabled={busy || expired}
        onClick={() => decide('send')}
      >
        <Send />
        Send to Telegram
      </Button>
      <div className="flex gap-2">
        <Button
          className="h-11 flex-1"
          variant="outline"
          disabled={busy}
          onClick={() => decide('edit')}
        >
          Edit
        </Button>
        <Button
          className="h-11 flex-1"
          variant="ghost"
          disabled={busy}
          onClick={() => decide('cancel')}
        >
          Cancel draft
        </Button>
      </div>
    </div>
  )
}

type Props = {
  visible: boolean
  account: Account
  room: Room
  profileScope: string
  back: () => void
  close: () => void
  revoke: () => void
  revoking: boolean
  reset: (message?: string) => void
  activity: boolean
  refreshed: () => void
}
const sentNotice = 'Sent. Refresh to see the latest messages.'
const titles = {
  chat: '',
  guide: 'My writing guide',
  counts: 'Message counts',
  revoke: 'Room access',
  review: 'Review message',
}

export function TelegramRoom({
  visible,
  account,
  room,
  profileScope,
  back,
  close,
  revoke,
  revoking,
  reset,
  activity,
  refreshed,
}: Props) {
  const [mode, open] = useState<keyof typeof titles>('chat')
  const [history, setHistory] = useState<History>()
  const [noticed] = useState(() => new Set<string>())
  const [older, isOlder] = useState(false)
  const [text, write] = useState('')
  const [reply, respond] = useState<Message>()
  const [preview, review] = useState<Preview>()
  const [status, report] = useState('')
  const lastUnknown = useRef(false)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const revision = useRef<string | undefined>(undefined)
  const guide = useOwnerGuide(profileScope)
  const files = useFiles('personal', undefined, 1)
  const file = files.files[0]
  const tooLong = file && text.length > 1024
  const target = useMemo(() => ({ accountId: account.id, roomId: room.id }), [account.id, room.id])
  const [controller] = useState(() => new AbortController())
  const { signal } = controller
  const fail = useCallback(
    (error: unknown) => {
      if (!signal.aborted)
        reset(error instanceof Error ? error.message : 'Reopen Scribe to continue.')
    },
    [reset, signal],
  )
  const load = useCallback(
    (before?: string) => {
      if (pending.current) return
      pending.current = true
      setHistory(undefined)
      void telegram
        .messages(signal, target, before)
        .then((page) => {
          setHistory(page)
          isOlder(Boolean(before))
          if (!before) report((current) => (current === sentNotice ? '' : current))
        })
        .catch((error) => fail(lastUnknown.current ? new Error(uncertain) : error))
        .finally(() => {
          pending.current = false
        })
    },
    [signal, target, fail],
  )
  useEffect(() => {
    load()
    return () => {
      controller.abort()
      // A review abandoned by closing Scribe can only be denied here.
      if (revision.current)
        void telegram
          .decide(new AbortController().signal, target, revision.current, false)
          .catch(() => {})
    }
  }, [controller, target, load])

  async function run<T>(operation: () => Promise<T>, sending = false) {
    if (pending.current || signal.aborted) return
    pending.current = true
    setBusy(true)
    report('')
    try {
      return await operation()
    } catch (error) {
      fail(sending ? new Error(uncertain) : error)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  async function prepare() {
    if ((!text.trim() && !file) || tooLong) return
    const next = await run(async () => {
      const result = await telegram.prepare(signal, target, text, reply?.id, file)
      revision.current = result.revision
      if (!(await matchesReview(file, result.file)))
        throw new Error('The file changed. Reopen Scribe and review it again.')
      return result
    })
    if (!next || signal.aborted) return
    if (
      next.account.id !== account.id ||
      next.account.name !== account.name ||
      next.room.id !== room.id ||
      next.room.name !== room.name ||
      next.room.type !== room.type ||
      next.room.accessVersion !== room.accessVersion ||
      !next.room.approved ||
      next.text !== text ||
      next.replyTo?.id !== reply?.id ||
      next.replyTo?.text !== reply?.text ||
      next.replyTo?.attachment?.name !== reply?.attachment?.name ||
      next.replyTo?.attachment?.type !== reply?.attachment?.type ||
      next.replyTo?.attachment?.size !== reply?.attachment?.size ||
      next.replyTo?.sender !== reply?.sender
    ) {
      reset('The account, destination or message changed. Review it again.')
      return
    }
    review(next)
    open('review')
  }
  async function decide(action: 'send' | 'edit' | 'cancel') {
    const send = action === 'send'
    if (
      !preview ||
      !revision.current ||
      pending.current ||
      (send && preview.expiresAt <= Date.now())
    )
      return
    revision.current = undefined
    const result = await run(() => telegram.decide(signal, target, preview.revision, send), send)
    if (!result || signal.aborted) return
    review(undefined)
    if (!send && result.status === 'denied') {
      if (action === 'cancel') {
        write('')
        respond(undefined)
        files.forget()
      }
      open('chat')
      return
    }
    write('')
    files.forget()
    respond(undefined)
    open('chat')
    lastUnknown.current = result.status === 'unknown'
    if (send && result.status === 'sent') report(sentNotice)
    else if (result.status === 'failed')
      report('Telegram could not send this message. Review a new draft to try again.')
    else report(uncertain)
  }

  const leave = mode === 'chat' ? back : () => open('chat')
  const refresh = (before?: string) => {
    if (!before) refreshed()
    load(before)
  }
  return (
    <>
      <header className="flex min-h-14 shrink-0 items-center gap-1 border-b px-1.5 py-1">
        {mode !== 'review' && (
          <Button
            size="icon"
            variant="ghost"
            aria-label={mode === 'chat' ? 'Back to Telegram rooms' : 'Back to Telegram chat'}
            onClick={leave}
          >
            <ArrowLeft className="size-5" />
          </Button>
        )}
        <div className="min-w-0 flex-1 pl-1">
          <h2 className="truncate font-semibold tracking-tight">{titles[mode] || room.name}</h2>
          <p className="truncate text-xs text-muted-foreground">Telegram · Scribe</p>
        </div>
        {mode === 'chat' && (
          <>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Refresh messages"
              disabled={busy || !history}
              onClick={() => refresh()}
            >
              <RefreshCw />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Room access"
              onClick={() => open('revoke')}
            >
              <LockKeyhole />
            </Button>
          </>
        )}
        <Button variant="ghost" size="icon" aria-label="Close Scribe" onClick={close}>
          <X className="size-5" />
        </Button>
      </header>
      {mode === 'revoke' ? (
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-sm">
          <h3 className="text-lg font-semibold">{room.name}</h3>
          <p>
            Revoke access to this Telegram room for {account.name} on every paired device? This
            closes the room and cancels pending reviews.
          </p>
          <Button
            variant="destructive"
            disabled={revoking}
            className="h-11 w-full"
            onClick={revoke}
          >
            Revoke room access
          </Button>
          <Button variant="outline" className="h-11 w-full" onClick={leave}>
            Keep access
          </Button>
        </div>
      ) : mode === 'guide' ? (
        <GuideEditor guide={guide} done={leave} />
      ) : mode === 'counts' ? (
        <Samples
          messages={history?.messages ?? []}
          busy={busy}
          compute={(ids) => run(() => telegram.style(signal, target, ids))}
          done={leave}
        />
      ) : mode === 'review' && preview ? (
        <Review
          preview={preview}
          file={file}
          busy={busy}
          decide={(action) => void decide(action)}
        />
      ) : (
        <>
          {activity && (
            <button
              type="button"
              className="flex min-h-11 shrink-0 items-center justify-center gap-2 bg-sky-500/10 px-3 text-sm font-medium"
              disabled={busy || !history}
              onClick={() => refresh()}
            >
              New Telegram activity · Refresh <ChevronRight className="size-4" />
            </button>
          )}
          {history ? (
            <Messages
              visible={visible}
              history={history}
              noticed={noticed}
              target={target}
              older={older}
              load={refresh}
              fail={fail}
              signal={signal}
              respond={(message) => {
                report('')
                respond(message)
              }}
            />
          ) : (
            <p className="m-auto p-3 text-sm text-muted-foreground" role="status">
              Loading messages…
            </p>
          )}
          <div className="scribe-composer shrink-0 space-y-1 border-t px-3 pt-1 pb-2">
            {status && (
              <p role="status" className="py-1 text-sm font-medium">
                {status}
              </p>
            )}
            {reply && (
              <div className="flex items-center gap-2 rounded-xl bg-secondary pl-3">
                <p className="min-w-0 flex-1 truncate text-sm">
                  Reply to {reply.sender} · {reply.text || reply.attachment?.name}
                </p>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Clear reply"
                  onClick={() => respond(undefined)}
                >
                  <X />
                </Button>
              </div>
            )}
            <GuideSummary guide={guide.guide} text={text} />
            <SelectedFiles draft={files} disabled={busy} />
            {tooLong && (
              <p role="alert" className="text-sm text-destructive">
                Shorten the caption to 1,024 characters.
              </p>
            )}
            <textarea
              className="field block max-h-36 resize-none px-3 py-2"
              autoComplete="off"
              spellCheck={false}
              aria-label="Telegram draft"
              placeholder="Write a Telegram message"
              value={text}
              rows={2}
              maxLength={file ? 1024 : 4096}
              disabled={busy}
              onChange={(e) => {
                report('')
                write(e.target.value)
              }}
            />
            <div className="flex items-center gap-1">
              <FileButton draft={files} disabled={busy} />
              <Button
                variant="ghost"
                size="icon"
                aria-label="Writing guide"
                title="Writing guide"
                onClick={() => open('guide')}
              >
                <BookOpen className="size-5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Message counts"
                title="Message counts"
                disabled={!history}
                onClick={() => open('counts')}
              >
                <ChartNoAxesColumn className="size-5" />
              </Button>
              <Button
                className="ml-auto h-11 rounded-full"
                disabled={(!text.trim() && !file) || tooLong || busy || !history}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => void prepare()}
              >
                <Check />
                Review
              </Button>
            </div>
          </div>
        </>
      )}
    </>
  )
}
