import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, Ellipsis, Plus, Square, X } from 'lucide-react'
import {
  promptLimit,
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
import { CopyButton } from './copy-button.tsx'
import { FollowUpCard, type Queue } from './follow-up.tsx'
import { useRevealEntry, useVisibleResult, type TurnTarget } from './continuity.tsx'
import { ios } from './device.ts'
import { Loading, Orb } from './welcome.tsx'
import { BotAvatar, coordinator } from './bots.tsx'
import { Handoff } from './handoff.tsx'
import { Questions } from './workflows.tsx'
import { MemoryReceipt } from './memory.tsx'
import { Attachments, FileButton, SelectedFiles, type FileDraft } from './attachments.tsx'
import './conversation.css'

const loadMarkdown = () => import('./markdown.tsx')
const Markdown = lazy(loadMarkdown)
const nativeDraftSizing = CSS.supports('field-sizing', 'content')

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
  followUp,
  blocked = false,
  brief = false,
}: {
  blocked?: boolean
  followUp?: Queue | undefined
  brief?: boolean
  files: FileDraft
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
  const [expanded, expand] = useState(false)
  const [queueing, queueBusy] = useState(false)
  const tooLong = prompt.length > promptLimit
  const ready = Boolean(
    (prompt.trim() || files.files.length) &&
    !tooLong &&
    !blocked &&
    selection &&
    !running &&
    !queueing &&
    !files.busy &&
    !files.unsupported,
  )
  const queued = followUp?.state.followUps?.some((item) => item.id === followUp.threadId)
  const canQueue =
    !blocked &&
    running &&
    followUp?.runId &&
    followUp.state.followUps &&
    !queued &&
    !files.busy &&
    !files.files.length &&
    selection &&
    !tooLong &&
    prompt.trim()
  async function queue() {
    if (!followUp?.runId || !canQueue || queueing) return
    queueBusy(true)
    const ok = await followUp.dispatch({
      type: 'followUp.queue',
      id: followUp.threadId,
      after: followUp.runId,
      prompt: prompt.trim(),
    })
    if (ok) setPrompt('')
    queueBusy(false)
  }
  function submit() {
    if (!ready) return
    // Start fetching the formatter while the model prepares its first token.
    void loadMarkdown().catch(() => {})
    send(prompt.trim())
    if (compact || ios || matchMedia('(pointer: coarse)').matches) input.current?.blur()
    else input.current?.focus()
  }
  useLayoutEffect(() => {
    if (!nativeDraftSizing && input.current) fitDraft(input.current)
  }, [prompt])
  useLayoutEffect(() => {
    if (nativeDraftSizing) return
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

  const field = (
    <textarea
      value={prompt}
      readOnly={files.busy || queueing}
      maxLength={promptLimit}
      aria-invalid={tooLong}
      rows={1}
      ref={input}
      aria-label={'Message ' + name}
      onChange={(event) => setPrompt(event.currentTarget.value)}
      placeholder={
        !selection
          ? 'Choose a model to start'
          : brief
            ? 'Ask Piteser privately…'
            : 'Message ' + name + '…'
      }
      className="block w-full resize-none border-none bg-transparent px-2 pt-1 pb-2 leading-6 outline-none placeholder:text-muted-foreground"
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.nativeEvent.isComposing) return
        const touch = ios || matchMedia('(pointer: coarse)').matches
        if (e.metaKey || e.ctrlKey || (!compact && !touch)) {
          e.preventDefault()
          submit()
        }
      }}
    />
  )
  const actions = (
    <>
      <Menu
        trigger={
          <Button
            type="button"
            variant={brief ? 'ghost' : 'outline'}
            className="rounded-full shadow-none"
            size="icon"
            aria-label={brief ? 'More tools' : 'Quick actions'}
          >
            {brief ? <Ellipsis /> : <Plus className="size-5" />}
          </Button>
        }
        items={tools.map(({ label, icon: Icon, key }) => ({
          label,
          icon: <Icon />,
          onSelect: () => open(key),
        }))}
      />
      <FileButton draft={files} switchModel={() => open('models')} />
      <Button
        type="button"
        variant="ghost"
        className="h-11 min-w-0 shrink gap-1.5 rounded-full px-2.5 text-[13px]"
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
    </>
  )
  const submitButton = running ? (
    <Button
      type="button"
      onClick={stop}
      size="icon"
      className="composer-send ml-auto"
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
      className="composer-send ml-auto disabled:opacity-30"
      aria-label="Send message"
    >
      <ArrowUp className="size-[22px]" strokeWidth={2.4} />
    </Button>
  )
  return (
    <form
      data-has-draft={prompt || files.files.length ? '' : undefined}
      className={cn('composer', brief && 'brief-composer', (queued || canQueue) && 'flex-wrap')}
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      {followUp && <FollowUpCard {...followUp} />}
      <SelectedFiles draft={files} />
      {tooLong && (
        <p role="alert" className="basis-full px-2 text-sm text-destructive">
          Shorten this draft by {prompt.length - promptLimit} characters to send.
        </p>
      )}
      {unavailable && (
        <p role="status" className="route-warning mb-2 px-2 text-sm text-destructive">
          {unavailable} is unavailable. Choose another model to send.
        </p>
      )}
      {brief ? (
        <>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="Quick actions"
            aria-expanded={expanded}
            onClick={() => expand(!expanded)}
          >
            {expanded ? <X className="size-5" /> : <Plus className="size-5" />}
          </Button>
          {expanded ? (
            <section aria-label="Message options" className="brief-options">
              {actions}
            </section>
          ) : !selection ? (
            <Button
              type="button"
              variant="ghost"
              className="brief-options h-11"
              onClick={() => open('models')}
            >
              Choose a model
            </Button>
          ) : null}
          {field}
          {submitButton}
        </>
      ) : (
        <>
          {field}
          {canQueue && (
            <section
              aria-label="Queue option"
              className="flex min-w-0 basis-full items-center gap-2 px-2"
            >
              <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                After this reply, with the same model
              </span>
              <Button
                type="button"
                className="min-h-11 shrink-0 rounded-full text-indigo-700 dark:text-indigo-300"
                variant="outline"
                disabled={queueing}
                onPointerDown={(event) => {
                  if (document.activeElement === input.current) event.preventDefault()
                }}
                onClick={() => void queue()}
              >
                Queue follow-up
              </Button>
            </section>
          )}
          <div className="mt-1 flex items-center gap-1">
            {actions}
            {submitButton}
          </div>
        </>
      )}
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

export type Streaming = Ask & {
  reply: string
  createdAt: number
  botName: string
  attachments?: Attachment[]
}

export function Conversation({
  state,
  threadId,
  jump,
  botId,
  turns,
  live,
  dispatch,
  retry,
}: {
  state: Workspace
  threadId: string
  jump?: TurnTarget | undefined
  botId: string
  turns: Turn[] | undefined
  live: Streaming | undefined
  dispatch: Dispatch
  retry: (() => void) | undefined
}) {
  const pane = useRef<HTMLDivElement>(null)
  // A queued resize can run after a scroll event but before React commits
  // the Latest button. Stop following immediately when the reader scrolls up.
  const reading = useRef(false)
  const followedTop = useRef<number | null>(null)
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
    const node = pane.current
    if (!node) return
    node.scrollTop = node.scrollHeight
    followedTop.current = node.scrollTop
  }
  function follow() {
    if (!reading.current) bottom()
  }
  useLayoutEffect(() => {
    follow()
  }, [last?.reply, last?.status, last?.id, scrolled, turns])
  const unread = state.unread?.find((m) => m.kind === 'thread' && m.id === threadId)
  const final = (id?: string) =>
    !!id && !!turns?.some((t) => t.id === id && (t.status === 'completed' || t.status === 'failed'))
  useVisibleResult(pane, unread, final(unread?.entryId))
  useRevealEntry(pane, jump?.threadId === threadId ? jump : undefined, final(jump?.turnId), reading)
  useEffect(() => {
    const target = pane.current?.firstElementChild
    if (!target) return
    const observer = new ResizeObserver(follow)
    observer.observe(target)
    if (pane.current) observer.observe(pane.current)
    return () => observer.disconnect()
  }, [Boolean(last)])
  if (!last) return <Loading {...(retry ? { retry } : {})} />
  return (
    <div className="relative min-h-0 flex-1">
      <div
        className="h-full overflow-y-auto overscroll-contain"
        role="region"
        aria-label="Conversation"
        ref={pane}
        onScroll={(event) => {
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget
          // A report can grow the pane before the previous scroll event
          // arrives. At the same offset the reader hasn't moved.
          if (!reading.current && scrollTop === followedTop.current) return
          followedTop.current = null
          reading.current = scrollHeight - scrollTop - clientHeight > 80
          setScrolled(reading.current)
        }}
      >
        <div className="reading-column space-y-5 pt-3 pb-4">
          {messages.map((turn) => {
            const receipt = receipts.get(turn.id)
            const approval = state.approvals.find((a) => a.id === turn.approvalId)
            const provider = state.providers.find((p) => p.id === turn.provider)
            const route = (provider?.label ?? turn.provider) + ' · ' + turn.model
            const streaming = turn.status === 'running'
            return (
              <article key={turn.id} className="chat-turn">
                {turn.prompt && (
                  <p
                    data-prompt={turn.id}
                    tabIndex={-1}
                    className="ml-auto w-fit max-w-[84%] scroll-mt-3 rounded-[20px] rounded-br-md bg-secondary px-3.5 py-2 text-base leading-6 whitespace-pre-wrap focus:ring-2 focus:ring-indigo-500/60"
                  >
                    {turn.prompt}
                  </p>
                )}
                {turn.attachments && (
                  <div className="ml-auto w-full max-w-[min(92%,340px)] pt-1.5">
                    <Attachments items={turn.attachments} />
                  </div>
                )}
                <div>
                  <div className="mt-2 -mr-2 flex min-h-11 items-center gap-2 text-sm font-semibold">
                    <BotAvatar
                      id={botId}
                      name={turn.botName ?? 'Piteser'}
                      className="size-5 text-xs"
                    />
                    <span className="max-w-[48%] truncate">
                      {turn.botName ?? (botId === coordinator ? 'Piteser' : 'Specialist')}
                    </span>
                    <span
                      title={route}
                      className="min-w-0 flex-1 truncate text-xs font-normal text-muted-foreground"
                    >
                      {route}
                    </span>
                    {turn.status === 'completed' && !approval && (
                      <CopyButton text={turn.reply} label="Copy reply" />
                    )}
                  </div>
                  {streaming && !turn.reply ? (
                    <div
                      className="flex items-center gap-2 py-2 text-sm text-muted-foreground"
                      role="status"
                    >
                      <span className="thinking" aria-hidden="true" />
                      Thinking…
                    </div>
                  ) : approval ? (
                    <ApprovalCard item={approval} state={state} dispatch={dispatch} />
                  ) : streaming || turn.status === 'completed' ? (
                    <>
                      <div
                        className="prose scroll-mt-3 rounded-lg focus:ring-2 focus:ring-indigo-500/60"
                        aria-busy={streaming}
                        tabIndex={-1}
                        data-result={streaming ? undefined : turn.id}
                      >
                        <Suspense fallback={<p className="whitespace-pre-wrap">{turn.reply}</p>}>
                          <Markdown text={turn.reply} streaming={streaming} />
                        </Suspense>
                      </div>
                      {turn.questionId && botId === coordinator && (
                        <Questions state={state} dispatch={dispatch} questionId={turn.questionId} />
                      )}
                      {turn.boardDraft && botId === coordinator && (
                        <Handoff state={state} dispatch={dispatch} draft={turn.boardDraft} />
                      )}
                      {botId === coordinator && state.automaticMemory !== undefined && receipt && (
                        <div className="-ml-3 flex flex-wrap items-center">
                          <MemoryReceipt turnId={turn.id} items={receipt} dispatch={dispatch} />
                        </div>
                      )}
                    </>
                  ) : (
                    <p
                      tabIndex={-1}
                      data-result={turn.status === 'failed' ? turn.id : undefined}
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
