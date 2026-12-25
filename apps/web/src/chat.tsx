import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, Check, Copy, Plus, Square, Paperclip } from 'lucide-react'
import {
  type Ask,
  type Attachment,
  type Memory,
  type Model,
  type ProviderInfo,
  type Turn,
  type Workspace,
} from '@piteser/core'
import { Button, cn, Menu } from '@piteser/ui'
import { ApprovalCard, tools, type Dispatch, type Tool } from './tools.tsx'
import { Loading, Orb } from './welcome.tsx'
import { BotAvatar, coordinator } from './bots.tsx'
import { MemoryReceipt } from './memory.tsx'
import { Attachments, FileButton, SelectedFiles, type FileDraft } from './attachments.tsx'

const Markdown = lazy(() => import('./markdown.tsx'))

function fitDraft(node: HTMLTextAreaElement) {
  node.style.height = 'auto'
  // Let rows=1 size an empty input. Its placeholder can wrap into many
  // lines while iOS is moving the app between the cover and inner display.
  if (node.value && node.clientWidth) node.style.height = node.scrollHeight + 'px'
}

export function Composer({
  name,
  selection,
  provider,
  unavailable,
  running,
  send,
  stop,
  open,
  compact,
  prompt,
  setPrompt,
  files,
  channel,
}: {
  files: FileDraft
  channel: boolean
  name: string
  prompt: string
  setPrompt: (text: string) => void
  selection: Model | undefined
  provider: ProviderInfo | undefined
  unavailable: string | undefined
  running: boolean
  send: (prompt: string) => void
  stop: () => void
  open: (key: Tool) => void
  compact: boolean
}) {
  const input = useRef<HTMLTextAreaElement>(null)
  const ready = Boolean(
    (prompt.trim() || files.files.length) &&
    selection &&
    !running &&
    !files.busy &&
    !files.unsupported,
  )
  function submit() {
    if (!ready) return
    send(prompt.trim())
    if (compact) input.current?.blur()
    else input.current?.focus()
  }
  useLayoutEffect(() => {
    if (input.current) fitDraft(input.current)
  }, [prompt])
  useLayoutEffect(() => {
    const node = input.current
    if (!node) return
    let width = node.clientWidth
    let frame = 0
    const observer = new ResizeObserver(() => {
      if (node.clientWidth === width) return
      width = node.clientWidth
      // Writing the observed height during delivery triggers another WebKit
      // resize in the same frame. Measure once after the layout settles.
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => fitDraft(node))
    })
    observer.observe(node)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [])

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <SelectedFiles draft={files} />
      {unavailable && (
        <p role="status" className="route-warning mb-2 px-2 text-sm text-destructive">
          {unavailable} is unavailable. Choose another model to send.
        </p>
      )}
      <textarea
        value={prompt}
        readOnly={files.busy}
        maxLength={16000}
        rows={1}
        ref={input}
        aria-label={'Message ' + name}
        onChange={(event) => setPrompt(event.currentTarget.value)}
        placeholder={selection ? 'Message ' + name + '…' : 'Choose a model to start'}
        className="block w-full resize-none border-none bg-transparent px-2 pt-1 pb-2 leading-6 outline-none placeholder:text-muted-foreground"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !compact) {
            e.preventDefault()
            submit()
          }
        }}
      />
      <div className="mt-1 flex items-center gap-1">
        <Menu
          trigger={
            <Button
              type="button"
              variant="outline"
              className="rounded-full shadow-none"
              size="icon"
              aria-label="Quick actions"
            >
              <Plus className="size-5" />
            </Button>
          }
          items={tools.map(({ label, icon: Icon, key }) => ({
            label,
            icon: <Icon />,
            onSelect: () => open(key),
          }))}
        />
        {channel ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Channel files"
            onClick={() => open('channel-files')}
          >
            <Paperclip className="size-[19px]" />
          </Button>
        ) : (
          <FileButton draft={files} switchModel={() => open('models')} />
        )}
        <Button
          type="button"
          variant="ghost"
          className="min-w-0 shrink gap-1.5 rounded-full px-2.5 text-[13px]"
          onClick={() => open('models')}
          aria-label="Choose a model"
        >
          <Orb
            className={cn(
              'size-[18px]',
              provider?.id === 'claude' && 'hue-rotate-145',
              provider?.id === 'codeo' && 'hue-rotate-310',
            )}
          />
          <span className="truncate">
            {provider && selection ? provider.label + ' · ' + selection.model : 'Choose a model'}
          </span>
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </Button>
        {running ? (
          <Button
            type="button"
            onClick={stop}
            size="icon"
            className="ml-auto"
            aria-label="Stop reply"
          >
            <Square className="size-4 fill-current" />
          </Button>
        ) : (
          <Button
            type="submit"
            onPointerDown={(event) => {
              // A tap must submit before Safari dismisses the keyboard and
              // moves this button out from under the user's finger.
              if (document.activeElement === input.current) event.preventDefault()
            }}
            disabled={!ready}
            size="icon"
            className="ml-auto disabled:opacity-30"
            aria-label="Send message"
          >
            <ArrowUp className="size-[22px]" strokeWidth={2.4} />
          </Button>
        )}
      </div>
    </form>
  )
}

export function Suggestions({ open }: { open: (key: Tool) => void }) {
  return (
    <div className="suggestions flex flex-wrap justify-center gap-2">
      {tools
        .filter((item) => item.key !== 'approvals' && item.key !== 'bots')
        .map(({ icon: Icon, key, label }) => (
          <Button
            type="button"
            onClick={() => open(key)}
            key={key}
            className="rounded-full text-[13px] shadow-none"
            variant="outline"
          >
            <Icon
              className={cn(
                'size-4',
                key === 'tasks'
                  ? 'text-blue-500'
                  : key === 'memory'
                    ? 'text-violet-500'
                    : 'text-emerald-600',
              )}
            />
            {label}
          </Button>
        ))}
    </div>
  )
}

function CopyButton({ text }: { text: string }) {
  const [copied, set] = useState(false)
  return (
    <Button
      className="text-muted-foreground"
      variant="ghost"
      size="icon"
      aria-label={copied ? 'Copied' : 'Copy reply'}
      onClick={() => {
        void navigator.clipboard
          .writeText(text)
          .then(() => {
            set(true)
            setTimeout(() => set(false), 1500)
          })
          .catch(() => {})
      }}
    >
      {copied ? <Check /> : <Copy className="size-3.5" />}
    </Button>
  )
}

export type Streaming = Ask & {
  reply: string
  createdAt: number
  botName: string
  attachments?: Attachment[]
}

export function Conversation({
  state,
  threadId,
  botId,
  turns,
  live,
  dispatch,
  retry,
}: {
  state: Workspace
  threadId: string
  botId: string
  turns: Turn[] | undefined
  live: Streaming | undefined
  dispatch: Dispatch
  retry: (() => void) | undefined
}) {
  const pane = useRef<HTMLDivElement>(null)
  const [scrolled, setScrolled] = useState(false)
  // Link receipts from the current provenance. Reviewing a previous message
  // must not rewrite that conversation or move it to the top of the inbox.
  const receipts = useMemo(() => {
    const byTurn = new Map<string, Memory[]>()
    for (const memory of state.memories) {
      if (memory.learned?.threadId !== threadId) continue
      const id = memory.learned.turnId
      const items = byTurn.get(id) ?? []
      items.push(memory)
      byTurn.set(id, items)
    }
    return byTurn
  }, [state.memories, threadId])
  const messages: Turn[] = [...(turns ?? [])]
  if (live) {
    const existing = messages.findIndex((m) => m.id === live.runId)
    const current: Turn = { ...live, id: live.runId, status: 'running' }
    if (existing === -1) messages.push(current)
    else if (messages[existing]?.status === 'running') messages[existing] = current
  }
  const last = messages.at(-1)
  function bottom() {
    if (pane.current) pane.current.scrollTop = pane.current.scrollHeight
  }
  useLayoutEffect(() => {
    if (!scrolled) bottom()
  }, [last?.reply, last?.status, last?.id, scrolled, turns])
  useEffect(() => {
    const target = pane.current?.firstElementChild
    if (!target || scrolled) return
    const observer = new ResizeObserver(bottom)
    observer.observe(target)
    if (pane.current) observer.observe(pane.current)
    return () => observer.disconnect()
  }, [scrolled, Boolean(last)])
  if (!last) return <Loading {...(retry ? { retry } : {})} />
  return (
    <div className="relative min-h-0 flex-1">
      <div
        className="h-full overflow-y-auto overscroll-contain"
        ref={pane}
        onScroll={(event) => {
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget
          setScrolled(scrollHeight - scrollTop - clientHeight > 80)
        }}
      >
        <div className="reading-column space-y-6 pt-3 pb-4">
          {messages.map((turn) => {
            const receipt = receipts.get(turn.id)
            const approval = state.approvals.find((a) => a.id === turn.approvalId)
            const provider = state.providers.find((p) => p.id === turn.provider)
            return (
              <article key={turn.id} className="space-y-5">
                {turn.prompt && (
                  <p className="ml-auto w-fit max-w-[84%] rounded-[22px] rounded-br-md bg-secondary px-4 py-2.5 text-base leading-relaxed whitespace-pre-wrap">
                    {turn.prompt}
                  </p>
                )}
                {turn.attachments && (
                  <div className="ml-auto w-full max-w-[min(92%,340px)]">
                    <Attachments items={turn.attachments} />
                  </div>
                )}
                <div>
                  <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
                    <BotAvatar
                      id={botId}
                      name={turn.botName ?? 'Piteser'}
                      className="size-6 text-xs"
                    />
                    <span className="max-w-[48%] truncate">
                      {turn.botName ?? (botId === coordinator ? 'Piteser' : 'Specialist')}
                    </span>
                    <span className="min-w-0 truncate text-xs font-normal text-muted-foreground">
                      {provider?.label} · {turn.model}
                    </span>
                  </div>
                  {turn.status === 'running' && !turn.reply ? (
                    <div
                      className="flex items-center gap-2 py-2 text-sm text-muted-foreground"
                      role="status"
                    >
                      <span className="thinking" aria-hidden="true" />
                      Thinking…
                    </div>
                  ) : approval ? (
                    <ApprovalCard item={approval} state={state} dispatch={dispatch} />
                  ) : turn.status === 'completed' ? (
                    <div className="prose">
                      <Suspense fallback={<p className="whitespace-pre-wrap">{turn.reply}</p>}>
                        <Markdown text={turn.reply} />
                      </Suspense>
                      <div className="-ml-3 mt-2 flex flex-wrap items-center">
                        <CopyButton text={turn.reply} />
                        {botId === coordinator && state.automaticMemory !== undefined && receipt ? (
                          <MemoryReceipt turnId={turn.id} items={receipt} dispatch={dispatch} />
                        ) : null}
                      </div>
                    </div>
                  ) : (
                    <p
                      className={cn(
                        'text-base leading-relaxed whitespace-pre-wrap',
                        turn.status === 'failed' && 'text-destructive',
                      )}
                    >
                      {turn.reply}
                    </p>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      </div>
      {scrolled && (
        <Button
          size="icon"
          variant="outline"
          className="absolute bottom-2 left-1/2 -translate-x-1/2 shadow-md"
          aria-label="Scroll to latest"
          onClick={bottom}
        >
          <ArrowDown />
        </Button>
      )}
    </div>
  )
}
