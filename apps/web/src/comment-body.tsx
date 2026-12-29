import { lazy, Suspense, useState } from 'react'
import { ArrowUpRight, ChevronDown, Download } from 'lucide-react'
import {
  type BoardComment,
  type Discussion,
  type SlackVerification,
  slackReportPeriod,
} from '@piteser/core'
import { Button, cn } from '@piteser/ui'
import { ExportFile } from './attachments.tsx'
import { ios, standalone } from './device.ts'
import { saveFile } from './file-transfer.ts'
import { PatchReview, type PatchReviewActions } from './patch-review.tsx'
import { WhatWasChecked } from './board-evidence.tsx'
import { commentText } from './comment-text.ts'
import './board.css'

const Markdown = lazy(() => import('./markdown.tsx'))

function PrivatePatch({
  patch,
  check,
  actions,
}: {
  patch: string
  check: BoardComment['patchCheck']
  actions?: PatchReviewActions | undefined
}) {
  const [ready, prepare] = useState<File>()
  function download() {
    const file = new File([patch], 'piteser.patch', { type: 'text/plain' })
    if (!ios || !standalone()) return saveFile(file)
    // Some iOS share sheets only accept plain text with a .txt extension.
    prepare(
      navigator.canShare?.({ files: [file] })
        ? file
        : new File([file], 'piteser.patch.txt', { type: file.type }),
    )
  }
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-1 text-sm font-medium">
        Private patch
        <Button variant="ghost" className="h-11" onClick={download}>
          <Download /> Download patch
        </Button>
      </div>
      <PatchReview patch={patch} check={check} actions={actions} />
      {ready && <ExportFile file={ready} close={() => prepare(undefined)} />}
    </div>
  )
}

function SlackResult({ check }: { check: SlackVerification }) {
  if (check.status !== 'verified') {
    const status = {
      not_found: 'No match',
      ambiguous: 'Multiple matches',
      no_access: 'No channel access',
      incomplete: 'Incomplete check',
      unavailable: 'Check unavailable',
    }
    return <span className="text-muted-foreground">Slack · {status[check.status]}</span>
  }
  return (
    <a
      href={check.permalink}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-11 min-w-0 items-center gap-1 text-emerald-700 hover:underline dark:text-emerald-300"
    >
      <span className="wrap-anywhere">
        Verified <span className="sr-only">Slack post </span>in #{check.channel}
      </span>
      <ArrowUpRight className="size-3.5 shrink-0" />
    </a>
  )
}

function SlackEvidence({ check }: { check: SlackVerification }) {
  const sent = check.status === 'verified' ? new Date(Number(check.messageTs) * 1000) : null
  return (
    <section aria-label="Slack evidence" className="text-sm wrap-anywhere">
      <div className="font-medium">
        <bdi>{check.title}</bdi> · #{check.channel}
      </div>
      {check.period && <div>{slackReportPeriod(check)}</div>}
      <div className="text-muted-foreground">
        {sent ? (
          <time dateTime={sent.toISOString()}>
            {sent.toLocaleString(undefined, {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
              timeZoneName: 'short',
            })}
          </time>
        ) : (
          <>Expected {check.date}</>
        )}{' '}
        · Bot {check.botId}
      </div>
    </section>
  )
}

export default function CommentBody({
  comment,
  post,
  actions,
}: {
  comment: BoardComment
  post?: Discussion | undefined
  actions?: PatchReviewActions
}) {
  const [expanded, setExpanded] = useState(false)
  if (!comment.body) return null
  const text = commentText(comment)
  const check = comment.slackVerification
  const proof =
    post && comment.boardRole === 'coordinator' ? (
      <WhatWasChecked post={post} summary={comment} />
    ) : null
  if (text === comment.body && !comment.patch && !check)
    return (
      <>
        <p className="text-[15px] leading-relaxed whitespace-pre-wrap">{text}</p>
        {proof}
      </>
    )
  const details = comment.body.startsWith(text + '\n\n')
    ? comment.body.slice(text.length + 2)
    : comment.body
  return (
    <div>
      <p className="text-[15px] leading-normal">{text}</p>
      <div className="flex flex-wrap items-center gap-x-4 text-[13px] font-medium">
        {check && <SlackResult check={check} />}
        <button
          className="inline-flex min-h-11 items-center gap-1 text-muted-foreground hover:text-foreground"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Hide details' : 'Show details'}
          <ChevronDown className={cn('size-3.5', expanded && 'rotate-180')} />
        </button>
      </div>
      {expanded && (
        <div className="prose board-details">
          {check && <SlackEvidence check={check} />}
          {text !== details && (
            <Suspense fallback={details}>
              <Markdown text={details} />
            </Suspense>
          )}
          {comment.patch && (
            <PrivatePatch patch={comment.patch} check={comment.patchCheck} actions={actions} />
          )}
        </div>
      )}
      {proof}
    </div>
  )
}
