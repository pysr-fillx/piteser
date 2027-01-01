import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Check, Send, Sparkles } from 'lucide-react'
import type { DmPreview } from '@piteser/slack/direct'
import type { SlackMessage, SlackRoom } from '@piteser/slack/personal'
import { Avatar } from '../components/message-parts.tsx'
import { Button } from '../components/ui/button.tsx'
import { Panel } from '../components/ui/controls.tsx'
import { decideDm, draftDm, reviewDm, ReviewError, type ReplyAccount } from './api.ts'
import type { Entry } from './messages.tsx'

export function canReply(account: ReplyAccount, room: SlackRoom, message: SlackMessage) {
  return (
    !!account.dmSender &&
    room.type === 'dm' &&
    !room.archived &&
    room.id.startsWith('D') &&
    message.senderId !== account.ownerId &&
    message.senderId !== 'USLACKBOT' &&
    /^[UW][A-Z0-9]+$/.test(message.senderId)
  )
}

type Props = { account: ReplyAccount; entry: Entry; name: string; close: () => void }

export function DmComposer({ account, entry: { room, message }, name, close }: Props) {
  const cache = useQueryClient()
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<DmPreview>()
  const [pending, setPending] = useState<'draft' | 'review' | 'send'>()
  const busy = !!pending
  const [error, setError] = useState('')
  const [outcome, setOutcome] = useState<'sent' | 'unknown'>()
  const sender = preview?.from ?? account.dmSender
  const recipient = preview?.to.name ?? name
  const threaded = preview?.threaded ?? message.threadId !== message.id
  const source = {
    channel: room.id,
    sender: message.senderId,
    message: message.id,
    thread: message.threadId,
  }

  async function prepare(action: 'draft' | 'review') {
    if (busy) return
    setPending(action)
    setError('')
    try {
      if (action === 'draft') setText((await draftDm(account.id, source)).text)
      else setPreview(await reviewDm(account.id, { action, source, text }))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not verify this DM. Try again.')
    } finally {
      setPending(undefined)
    }
  }
  function dismiss(edit = false) {
    if (busy) return
    if (preview && !outcome) void decideDm(account.id, preview.revision, 'cancel').catch(() => {})
    if (edit) setPreview(undefined)
    else close()
  }
  async function send() {
    if (!preview || busy) return
    setPending('send')
    try {
      const result = await decideDm(account.id, preview.revision, 'send')
      if (result.status === 'sent') {
        setOutcome('sent')
        void cache.invalidateQueries({
          queryKey: ['slack-personal', account.id, { read: 'messages', channel: room.id }],
        })
        void cache.invalidateQueries({
          queryKey: ['slack-personal', account.id, 'recent', room.id],
        })
      } else if (result.status === 'unknown') {
        setOutcome('unknown')
      } else {
        setPreview(undefined)
        setError('Slack declined this message. Check the conversation and review your draft again.')
      }
    } catch (e) {
      if (e instanceof ReviewError) {
        setPreview(undefined)
        setError(e.message)
      } else setOutcome('unknown')
    } finally {
      setPending(undefined)
    }
  }

  return (
    <Panel
      title={outcome ? 'DM delivery' : preview ? 'Review DM' : 'Reply by DM'}
      onClose={() => dismiss()}
    >
      <div className="personal-review">
        <div className="flex items-center gap-3">
          <Avatar name={recipient} />
          <div className="min-w-0">
            <p className="font-semibold">
              <bdi>{recipient}</bdi>
              {preview?.to.bot && <span className="ml-2 text-xs text-muted">App</span>}
            </p>
            <p className="text-xs text-muted">
              <bdi>{account.workspace}</bdi> · <code>{message.senderId}</code>
            </p>
          </div>
        </div>
        {outcome === 'sent' ? (
          <p role="status" className="flex items-center gap-2">
            <Check size={16} /> Sent from your Slack account.
          </p>
        ) : (
          <>
            <blockquote className="whitespace-pre-wrap" dir="auto">
              {(preview?.to.text ?? message.text) || 'Message with an attachment'}
            </blockquote>
            <p className="text-sm">
              From{' '}
              <strong>
                <bdi>{sender?.name}</bdi>
              </strong>{' '}
              · <code>{sender?.id}</code>
              <span className="block text-xs text-muted">
                {threaded ? 'Replies in this DM thread.' : 'Sends in this one-to-one DM.'}
              </span>
            </p>
          </>
        )}
        {preview ? (
          <div className="personal-preview" dir="auto">
            {preview.text}
          </div>
        ) : (
          <div className="grid gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label htmlFor="slack-dm-text" className="font-medium">
                Your reply
              </label>
              {account.dmDrafts && message.text && !text && (
                <Button
                  size="small"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void prepare('draft')}
                >
                  <Sparkles size={14} />
                  {pending === 'draft' ? 'Drafting…' : 'Draft with Piteser'}
                </Button>
              )}
            </div>
            <textarea
              id="slack-dm-text"
              className="w-full resize-y rounded-xl border border-line bg-panel p-3 text-base font-normal focus:border-accent focus:outline-none sm:text-sm"
              placeholder="Write a message…"
              dir="auto"
              rows={4}
              maxLength={4000}
              disabled={busy}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
        )}
        {outcome === 'unknown' && (
          <p className="notice" role="alert">
            Delivery is uncertain. Check the DM in Slack before sending again.
          </p>
        )}
        {error && (
          <p role="alert" className="notice">
            {error}
          </p>
        )}
        {!outcome && (
          <small className="text-muted">
            {preview
              ? 'Sends as you. Review expires at ' +
                new Date(preview.expiresAt).toLocaleTimeString([], {
                  hour: 'numeric',
                  minute: '2-digit',
                }) +
                '.'
              : account.dmDrafts && !text
                ? 'Drafting uses only this message and a local model.'
                : 'Check the facts before sending. You can edit your reply.'}
          </small>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {outcome ? (
            <Button onClick={close}>Done</Button>
          ) : preview ? (
            <>
              <Button disabled={busy} onClick={() => dismiss(true)}>
                Edit draft
              </Button>
              <Button variant="solid" disabled={busy} onClick={() => void send()}>
                <Send size={15} />
                {busy ? 'Sending…' : 'Send as me'}
              </Button>
            </>
          ) : (
            <>
              <Button disabled={busy} onClick={() => dismiss()}>
                Cancel
              </Button>
              <Button
                variant="solid"
                disabled={busy || !text.trim()}
                onClick={() => void prepare('review')}
              >
                {pending === 'review' ? 'Checking DM…' : 'Review DM'}
              </Button>
            </>
          )}
        </div>
      </div>
    </Panel>
  )
}
