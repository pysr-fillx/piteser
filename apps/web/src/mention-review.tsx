import { useId, useState } from 'react'
import {
  ArrowUpRight,
  Bot,
  ChevronDown,
  MessageSquarePlus,
  Send,
  SlidersHorizontal,
  UserRound,
} from 'lucide-react'
import {
  matchesRule,
  movingFromChatToSlack,
  slackChecks,
  slackDisplayText,
  slackReplyLimit,
  slackUserTag,
  type SlackRequest,
  type SlackRule,
  type Workspace,
} from '@piteser/core'
import { Button } from '@piteser/ui'
import {
  channelName,
  mentionParts,
  mentionStatus,
  mentionSubject,
  mentionText,
  senderKind,
  senderName,
} from './mention.ts'
import { Handoff } from './handoff.tsx'
import { MentionResearch } from './mention-research.tsx'
import type { Dispatch } from './tools.tsx'

type Props = {
  state: Workspace
  dispatch: Dispatch
}

// Use reviewed phrases only. A public draft never copies private repository evidence.
function acknowledgment(request: SlackRequest) {
  if (request.research?.decision === 'clarify') {
    if (movingFromChatToSlack(request.text))
      return 'Got it. I’m checking which job sends the post. Could you share a link to the last Google Chat post so I can confirm the source before changing delivery?'
    return 'Thanks for flagging this. Could you share a link to the specific example so I can confirm what needs changing?'
  }
  return 'Thanks for flagging this. I’ll look into it before making any changes.'
}

function threadTime(timestamp: string) {
  const start = new Date(Number(timestamp) * 1000)
  if (!Number.isFinite(start.getTime())) return timestamp
  return start.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

// Installed iOS shrinks the sheet after it has already scrolled to the caret.
// Leave room below the field for Dismiss and Review reply as the keyboard opens.
function keepReplyVisible(field: HTMLTextAreaElement | null) {
  const panel = field?.closest('[role="dialog"]')
  if (!field || !panel) return
  const reveal = () => {
    if (document.activeElement === field) field.scrollIntoView({ block: 'nearest' })
  }
  const resize = new ResizeObserver(reveal)
  resize.observe(panel)
  // A research report can arrive above the reply while the keyboard is up.
  const content = field.closest('[data-mention-review]')
  if (content) resize.observe(content)
  field.addEventListener('focus', reveal)
  return () => {
    resize.disconnect()
    field.removeEventListener('focus', reveal)
  }
}

function Identity({
  item,
  details = false,
}: {
  item: SlackRequest | SlackRule
  details?: boolean
}) {
  const Icon = item.sender === 'bot' ? Bot : UserRound
  return (
    <div className="flex items-start gap-2">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div>
        <p className="font-medium">
          <bdi>{senderName(item)}</bdi> · {senderKind[item.sender]}
        </p>
        <p className="text-xs text-muted-foreground">
          {details && item.senderLabel && item.senderId + ' · '}
          <bdi>{channelName(item)}</bdi>
          {details && item.channelLabel && ' (' + item.channelId + ')'}
          {details && ' · ' + item.teamId}
        </p>
      </div>
    </div>
  )
}

function MentionBody({ request }: { request: SlackRequest }) {
  const { recipients, body } = mentionParts(request.text)
  const chip = (tag: string, index: number) => (
    <bdi
      key={index}
      className="inline-block max-w-full rounded-md bg-indigo-500/10 px-1 py-0.5 text-sm leading-4 font-medium text-indigo-700 dark:text-indigo-300"
    >
      {slackDisplayText(tag, request.userLabels)}
    </bdi>
  )
  const content = []
  let end = 0
  for (const tag of body.matchAll(slackUserTag)) {
    content.push(body.slice(end, tag.index), chip(tag[0], tag.index))
    end = tag.index + tag[0].length
  }
  content.push(body.slice(end))
  return (
    <blockquote className="max-h-[clamp(10rem,33dvh,20rem)] overflow-y-auto rounded-xl bg-secondary px-3 py-2.5 text-[15px]">
      {!!recipients.length && (
        <div className="mb-2 flex flex-wrap gap-1">{recipients.map(chip)}</div>
      )}
      <p className="whitespace-pre-wrap" dir="auto">
        {body ? content : 'Mention without text'}
      </p>
    </blockquote>
  )
}

function CheckReplies() {
  return (
    <div className="space-y-2 text-sm">
      <p>
        Only plain <strong>ping</strong> or <strong>help</strong> mentions get a fixed reply, once
        per Slack thread. Everyone in the channel can read it. You approve all other replies.
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-2 rounded-xl bg-secondary p-3">
        {Object.entries(slackChecks).map(([name, reply]) => (
          <div key={name} className="contents">
            <dt className="font-medium">{name}</dt>
            <dd>{reply}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function TurnOff({ rule, dispatch }: { rule: SlackRule; dispatch: Dispatch }) {
  const [busy, setBusy] = useState(false)
  return (
    <Button
      variant="outline"
      className="h-11 rounded-full"
      aria-label={'Turn off automatic replies for ' + senderName(rule) + ' in ' + channelName(rule)}
      disabled={busy}
      onClick={async () => {
        setBusy(true)
        await dispatch({ type: 'slack.revoke', id: rule.id })
        setBusy(false)
      }}
    >
      Turn off
    </Button>
  )
}

export function AutomaticReplies({ state, dispatch }: Props) {
  return (
    <div className="space-y-3 text-sm">
      <CheckReplies />
      {state.slackRules?.length ? (
        <div className="divide-y">
          <h3 className="pb-2 font-medium">Enabled in Slack</h3>
          {state.slackRules.map((rule) => (
            <div key={rule.id} className="flex items-center justify-between gap-2 py-2">
              <Identity item={rule} details />
              <TurnOff rule={rule} dispatch={dispatch} />
            </div>
          ))}
        </div>
      ) : (
        <p role="status" className="text-muted-foreground">
          Automatic replies are off. Open a Slack mention to allow a specific sender in one channel.
        </p>
      )}
    </div>
  )
}

function SenderRule({ request, state, dispatch }: Props & { request: SlackRequest }) {
  const [expanded, expand] = useState(false)
  const [busy, setBusy] = useState(false)
  const rule = state.slackRules?.find((item) => matchesRule(request, item))
  if (request.sender === 'owner' || !state.slackRules || (!rule && !state.slackReplies)) return null
  return (
    <div className="border-t">
      <Button
        className="h-11 w-full justify-start px-0 has-[>svg]:px-0"
        variant="ghost"
        aria-label="Automatic replies"
        aria-expanded={expanded}
        onClick={() => expand(!expanded)}
      >
        <SlidersHorizontal /> Automatic replies
        <span className="ml-auto text-muted-foreground">{rule ? 'On' : 'Off'}</span>
        <ChevronDown className={expanded ? 'rotate-180' : ''} />
      </Button>
      {expanded && (
        <div className="space-y-3 py-2">
          <p>Applies only to future mentions from this sender in this channel.</p>
          <Identity item={request} details />
          <CheckReplies />
          {rule ? (
            <TurnOff rule={rule} dispatch={dispatch} />
          ) : (
            <Button
              className="h-11 rounded-full"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                await dispatch({ type: 'slack.allow', id: request.id })
                setBusy(false)
              }}
            >
              Enable automatic replies
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

export function MentionReview({ request, state, dispatch }: Props & { request: SlackRequest }) {
  const { id, version, status, reply, teamId, channelId, threadTs } = request
  const fieldId = useId()
  // The private composer never owns this draft. Freeze both text and version
  // for review so a second device can't silently change what is approved.
  const [draft, write] = useState(status === 'failed' ? (reply ?? '') : '')
  const [preview, review] = useState<{ text: string; version: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [unconfirmed, warn] = useState<number>()
  const text = draft.trim()
  const overLimit = text.length > slackReplyLimit
  const editable = status === 'pending' || status === 'failed'
  const confirming = editable && preview?.version === version && state.slackReplies
  const channel = new URLSearchParams({ channel: channelId, team: teamId })
  const canDelegate = request.text.trim() && !request.resolved && (editable || status === 'sent')
  return (
    <div data-mention-review className="space-y-3 text-sm">
      <Identity item={request} details={!!confirming} />
      <MentionBody request={request} />
      <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-muted-foreground">
        <span title={threadTs}>Thread · {threadTime(threadTs)}</span>
        <a
          href={'https://slack.com/app_redirect?' + channel}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center gap-1 text-foreground"
        >
          Open channel in Slack <ArrowUpRight className="size-3.5" />
        </a>
      </div>
      <div role="status" className="space-y-1">
        <p className="font-medium">{mentionStatus(request)}</p>
        <p className="text-muted-foreground">
          {request.boardQueued && status === 'pending'
            ? 'Queued for private Board research. No reply sent.'
            : request.delegated && status === 'pending'
              ? 'Piteser started private research on the Board. No reply sent.'
              : request.reason}
        </p>
        {reply && (
          <p
            className="max-h-40 overflow-y-auto rounded-xl border p-3 whitespace-pre-wrap"
            dir="auto"
          >
            {reply}
          </p>
        )}
        {status === 'unknown' && (
          <p>Check Slack before dismissing. Delivery is uncertain and Piteser won’t retry.</p>
        )}
        {!editable && text && text !== reply && (
          <div className="rounded-xl border p-3">
            <p className="text-xs text-muted-foreground">Your unsent draft</p>
            <p className="whitespace-pre-wrap" dir="auto">
              {draft}
            </p>
          </div>
        )}
      </div>
      {confirming ? (
        <div className="space-y-3 border-t pt-3">
          <h3 className="font-semibold">
            Post to <bdi>{channelName(request)}</bdi> as Piteser?
          </h3>
          <p className="text-muted-foreground">
            Everyone in this channel can read the reply.
            <span className="block text-xs">
              {teamId} · {channelId} · Thread {threadTs}
            </span>
          </p>
          <p className="rounded-xl bg-secondary p-3 whitespace-pre-wrap" dir="auto">
            {preview.text}
          </p>
          <div className="flex flex-wrap justify-between gap-2">
            <Button
              className="h-11 rounded-full"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                const ok = await dispatch({ type: 'slack.reply', id, ...preview })
                if (!ok) warn(preview.version)
                review(null)
                setBusy(false)
              }}
            >
              <Send /> Send to Slack
            </Button>
            <Button
              className="h-11 rounded-full"
              variant="outline"
              disabled={busy}
              onClick={() => review(null)}
            >
              Edit reply
            </Button>
          </div>
        </div>
      ) : (
        <>
          {!request.boardQueued && (request.delegated || canDelegate) && (
            <Handoff
              state={state}
              dispatch={dispatch}
              keepDraft={!!text && (editable || text !== reply)}
              draft={{
                id: 'brief-' + request.id,
                title: mentionSubject(request)
                  .trim()
                  .replace(/\s+/g, ' ')
                  .slice(0, 80)
                  .toWellFormed(),
                body: mentionText(request),
              }}
            />
          )}
          <MentionResearch
            request={request}
            enabled={!!state.slackResearchEnabled}
            dispatch={dispatch}
          />
          {editable &&
            (state.slackReplies ? (
              <div>
                <div className="flex flex-wrap items-center justify-between gap-x-2">
                  <label htmlFor={fieldId} className="font-medium">
                    Reply to Slack
                  </label>
                  <Button
                    variant="ghost"
                    className="h-11 rounded-full text-xs has-[>svg]:px-1.5"
                    disabled={busy || !!draft}
                    onClick={() => write((current) => current || acknowledgment(request))}
                  >
                    <MessageSquarePlus /> Draft acknowledgment
                  </Button>
                </div>
                <textarea
                  id={fieldId}
                  ref={keepReplyVisible}
                  className="field block max-h-[max(44px,var(--available)-10rem)] scroll-mb-16 resize-y py-2"
                  rows={3}
                  value={draft}
                  disabled={busy}
                  aria-invalid={overLimit}
                  onChange={(event) => write(event.target.value)}
                  placeholder="Reply in the Slack thread…"
                />
                {overLimit && (
                  <span role="alert" className="text-xs text-destructive">
                    Shorten your reply to {slackReplyLimit} characters.
                  </span>
                )}
              </div>
            ) : (
              <p>Slack replies are unavailable.</p>
            ))}
          {editable && unconfirmed === version && (
            <p role="alert">Couldn’t confirm delivery. Check Slack before trying again.</p>
          )}
          {(editable || status === 'unknown') && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                variant="ghost"
                className="h-11 rounded-full"
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  await dispatch({ type: 'slack.dismiss', id, version })
                  setBusy(false)
                }}
              >
                Dismiss
              </Button>
              {editable && state.slackReplies && (
                <Button
                  className="h-11 rounded-full"
                  disabled={busy || !text || overLimit}
                  onClick={() => review({ text, version })}
                >
                  Review reply
                </Button>
              )}
            </div>
          )}
          <SenderRule state={state} request={request} dispatch={dispatch} />
        </>
      )}
    </div>
  )
}
