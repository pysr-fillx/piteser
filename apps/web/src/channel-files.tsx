import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Files, RefreshCw, Send } from 'lucide-react'
import { z } from 'zod'
import { attachment } from '@piteser/core'
import { Button, Panel } from '@piteser/ui'
import { setPaired } from './api.ts'
import { DownloadFile, FileButton, FileReview, SelectedFiles, useFiles } from './attachments.tsx'
import { matchesReview, privateForm, reviewedFile } from './file-transfer.ts'

const labels = { slack: 'Slack', telegram: 'Telegram bot' }
const capability = z.object({ enabled: z.boolean(), read: z.boolean(), send: z.boolean() })
const target = z.object({
  id: z.string(),
  source: z.enum(['slack', 'telegram']),
  recipient: z.string(),
  thread: z.string(),
})
const entry = target.extend({ files: attachment.array(), updatedAt: z.number() })
const listing = z.object({
  capabilities: z.object({ slack: capability, telegram: capability }),
  conversations: entry.array(),
})
const preview = target.extend({
  text: z.string(),
  revision: z.uuid(),
  expiresAt: z.number(),
  file: reviewedFile,
})
const outcome = z.object({ status: z.enum(['denied', 'sent', 'unknown', 'failed']) })
type Entry = z.infer<typeof entry>
type Capabilities = z.infer<typeof capability>
type Review = z.infer<typeof preview>

// Direct messages have their own transfer endpoints and review records.
// No incoming file or outgoing caption enters the model transcript.
async function request(path: string, signal: AbortSignal, body?: FormData | object) {
  const response = await fetch('/api/channel-files' + path, {
    cache: 'no-store',
    credentials: 'same-origin',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
    ...(!body
      ? {}
      : body instanceof FormData
        ? { method: 'POST', body }
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
  })
  if (response.status === 401) setPaired(false)
  if (!response.ok) throw new Error('Channel request failed')
  return response
}

function CapabilitiesRow({ source, access }: { source: Entry['source']; access: Capabilities }) {
  return (
    <div className="rounded-2xl bg-secondary p-3">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="font-medium">{labels[source]}</span>
        <span className="text-xs text-muted-foreground">
          {!access.enabled
            ? 'Off in this process'
            : access.read && access.send
              ? 'Download and send'
              : access.read
                ? 'Download only'
                : access.send
                  ? 'Send only'
                  : 'No file permission'}
        </span>
      </div>
      {source === 'slack' && access.enabled && (!access.read || !access.send) && (
        <p className="mt-1 text-xs leading-relaxed">
          Add{' '}
          {(!access.read ? ['files:read'] : [])
            .concat(!access.send ? ['files:write'] : [])
            .join(' and ')}{' '}
          to the Slack bot and reinstall it in your workspace.
        </p>
      )}
    </div>
  )
}

export function ChannelFiles({
  initial,
  close,
}: {
  initial: string | undefined
  close: () => void
}) {
  const [data, set] = useState<z.infer<typeof listing>>()
  const [selected, choose] = useState(initial)
  const [refresh, retry] = useState(0)
  const [failed, error] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    error(false)
    request('', controller.signal)
      .then((r) => r.json())
      .then((value) => {
        if (!controller.signal.aborted) set(listing.parse(value))
      })
      .catch(() => {
        if (!controller.signal.aborted) error(true)
      })
    return () => controller.abort()
  }, [refresh])
  const room = data?.conversations.find((item) => item.id === selected)
  return (
    <Panel title={room ? labels[room.source] + ' files' : 'Channel files'} close={close}>
      {!data && !failed ? (
        <p role="status" className="p-5 text-center text-sm text-muted-foreground">
          Loading channel files…
        </p>
      ) : room && data ? (
        <Transfer
          key={room.id}
          room={room}
          access={data.capabilities[room.source]}
          back={() => choose(undefined)}
        />
      ) : (
        <div className="space-y-3">
          <p className="text-sm leading-relaxed text-muted-foreground">
            File transfers for your direct messages with the Slack and Telegram bots. Files and
            captions stay out of AI requests.
          </p>
          {failed && (
            <p role="alert" className="text-sm text-destructive">
              Couldn’t load channel files. Check the connection and try again.
            </p>
          )}
          {data && (
            <>
              <div className="space-y-2">
                <CapabilitiesRow source="slack" access={data.capabilities.slack} />
                <CapabilitiesRow source="telegram" access={data.capabilities.telegram} />
              </div>
              {!data.conversations.length && (
                <p className="rounded-2xl border p-4 text-sm">
                  No direct messages here yet. Send a message from your connected owner account to
                  start a conversation.
                </p>
              )}
              {selected && (
                <p role="status" className="text-sm">
                  This conversation has no file channel available.
                </p>
              )}
              {data.conversations.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="flex min-h-16 w-full items-center gap-3 border-b py-3 text-left"
                  onClick={() => choose(item.id)}
                >
                  <Files className="size-5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{item.recipient}</span>
                    <span className="block text-xs text-muted-foreground">
                      {item.thread} · {item.files.length}{' '}
                      {item.files.length === 1 ? 'file' : 'files'}
                    </span>
                  </span>
                  <ChevronRight className="size-4 shrink-0" />
                </button>
              ))}
            </>
          )}
          <Button
            variant="outline"
            className="h-11 w-full"
            onClick={() => {
              set(undefined)
              retry((n) => n + 1)
            }}
          >
            <RefreshCw />
            Refresh channel files
          </Button>
        </div>
      )}
    </Panel>
  )
}

function Transfer({ room, access, back }: { room: Entry; access: Capabilities; back: () => void }) {
  const files = useFiles(room.id, undefined, 1)
  const file = files.files[0]
  const [text, write] = useState('')
  const [review, setReview] = useState<Review>()
  const [busy, setBusy] = useState(false)
  const [notice, report] = useState('')
  const [expired, expire] = useState(false)
  const [controller] = useState(() => new AbortController())
  const active = useRef<string | undefined>(undefined)
  const pending = useRef(false)
  const { signal } = controller
  useEffect(
    () => () => {
      controller.abort()
      if (active.current)
        void request('/decide', new AbortController().signal, {
          id: room.id,
          revision: active.current,
          approve: false,
        }).catch(() => {})
    },
    [room.id, controller],
  )
  useEffect(() => {
    if (!review) return
    const timer = setTimeout(() => expire(true), Math.max(0, review.expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [review])
  const uncertain =
    'Delivery is uncertain. Check ' + labels[room.source] + ' before sending another file.'
  async function run(operation: () => Promise<void>, failure: string) {
    if (pending.current || signal.aborted) return
    pending.current = true
    setBusy(true)
    report('')
    try {
      await operation()
    } catch {
      if (!signal.aborted) report(failure)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const prepare = () =>
    run(async () => {
      if (!file) return
      const response = await request('/draft', signal, privateForm(file, { id: room.id, text }))
      const next = preview.parse(await response.json())
      signal.throwIfAborted()
      active.current = next.revision
      if (
        next.id !== room.id ||
        next.source !== room.source ||
        next.recipient !== room.recipient ||
        next.thread !== room.thread ||
        next.text !== text ||
        !(await matchesReview(file, next.file))
      ) {
        await request('/decide', signal, { id: room.id, revision: next.revision, approve: false })
        active.current = undefined
        throw new Error('Review changed')
      }
      signal.throwIfAborted()
      expire(false)
      setReview(next)
    }, 'Could not verify the file and destination. Check them and review again.')
  function decide(choice: 'send' | 'edit' | 'cancel') {
    const approve = choice === 'send'
    return run(
      async () => {
        if (!review || active.current !== review.revision) return
        if (approve && review.expiresAt <= Date.now()) {
          expire(true)
          return
        }
        active.current = undefined
        setReview(undefined)
        if (choice !== 'edit') {
          files.forget()
          write('')
        }
        const response = await request('/decide', signal, {
          id: room.id,
          revision: review.revision,
          approve,
        })
        const { status } = outcome.parse(await response.json())
        if (!approve) {
          if (status !== 'denied') throw new Error()
          return
        }
        report(
          status === 'sent'
            ? 'File sent to ' + labels[room.source] + '.'
            : status === 'failed'
              ? 'Could not send the file. Choose a file to start a new review.'
              : uncertain,
        )
      },
      approve ? uncertain : 'The review ended. Choose a new file to review again.',
    )
  }
  return (
    <div className="space-y-4">
      {!review && (
        <Button variant="ghost" disabled={busy} onClick={back} className="-ml-2 h-11">
          <ArrowLeft />
          All channels
        </Button>
      )}
      <section className="space-y-1 rounded-2xl bg-secondary p-3 text-sm">
        <p className="section-label">{review ? 'Sending to' : 'Direct message'}</p>
        <p className="font-medium">{room.recipient}</p>
        <p className="text-xs text-muted-foreground">{room.thread}</p>
      </section>
      {notice && (
        <p role="status" className="text-sm font-medium">
          {notice}
        </p>
      )}
      {review && file ? (
        <>
          <FileReview file={review.file} source={file} />
          {review.text && <p className="whitespace-pre-wrap">{review.text}</p>}
          <p className="text-sm text-muted-foreground">
            {expired
              ? 'Review expired. Edit to review again.'
              : 'One file will be sent. Review expires at ' +
                new Date(review.expiresAt).toLocaleTimeString() +
                '.'}
          </p>
          <Button
            className="h-12 w-full"
            disabled={busy || expired}
            onClick={() => void decide('send')}
          >
            <Send />
            Send to {labels[room.source]}
          </Button>
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="h-11 flex-1"
              disabled={busy}
              onClick={() => void decide('edit')}
            >
              Edit
            </Button>
            <Button
              variant="ghost"
              className="h-11 flex-1"
              disabled={busy}
              onClick={() => void decide('cancel')}
            >
              Cancel draft
            </Button>
          </div>
        </>
      ) : (
        <>
          {access.send && (
            <>
              <SelectedFiles draft={files} disabled={busy} />
              {!file && <FileButton draft={files} expanded disabled={busy} />}
              {file && (
                <>
                  <textarea
                    className="field block resize-none py-2"
                    rows={3}
                    maxLength={1024}
                    value={text}
                    disabled={busy}
                    autoComplete="off"
                    aria-label="File caption"
                    placeholder="Add a caption (optional)"
                    onChange={(e) => write(e.target.value)}
                  />
                  <Button
                    className="h-11 w-full"
                    disabled={busy}
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => void prepare()}
                  >
                    Review file
                  </Button>
                </>
              )}
            </>
          )}
          {(!access.send || !access.read) && (
            <CapabilitiesRow source={room.source} access={access} />
          )}
          {access.read && (
            <section className="space-y-2">
              <h3 className="section-label">Received files</h3>
              {room.files.map((item) => (
                <DownloadFile
                  key={item.id}
                  file={item}
                  disabled={busy}
                  source={(operation) =>
                    request('/' + item.id, AbortSignal.any([signal, operation]))
                  }
                  fail={() =>
                    report('Download unavailable. Check the file and channel permissions.')
                  }
                />
              ))}
              {!room.files.length && (
                <p className="text-sm text-muted-foreground">No supported files yet.</p>
              )}
            </section>
          )}
        </>
      )}
    </div>
  )
}
