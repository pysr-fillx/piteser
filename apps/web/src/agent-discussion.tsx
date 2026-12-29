import { lazy, Suspense, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, ChevronDown, LoaderCircle, UsersRound } from 'lucide-react'
import {
  boardReviewDue,
  inboxTarget,
  latestAssignment,
  type Discussion,
  type DiscussionSummary,
  type InboxRecord,
  type SlackRequest,
} from '@piteser/core'
import type { Dispatch } from './tools.tsx'
import { Button } from '@piteser/ui'
import { api } from './api.ts'
import { commentText } from './comment-text.ts'
import { participantId, Person } from './invite.tsx'

const CommentBody = lazy(() => import('./comment-body.tsx'))

// Only the current assignment belongs to this summary. A failed or superseded
// run must not inherit the coordinator's answer from an earlier discussion.
function reports(discussion?: Discussion) {
  if (!discussion) return []
  const assignment = latestAssignment(discussion)
  if (!assignment) return []
  const delegation = discussion.run?.delegation
  const team = delegation ? [...delegation.specialists, delegation.coordinator] : []
  return discussion.comments.flatMap((comment) =>
    comment.runId === assignment.id && comment.boardRole && comment.author
      ? [{ comment, id: participantId(comment.author, team), name: comment.author.name }]
      : [],
  )
}

type Review = {
  request: SlackRequest
  assignment: DiscussionSummary['assignment']
  record: InboxRecord | undefined
  dispatch: Dispatch
}

function BoardReview({ review, discussion }: { review: Review; discussion: Discussion }) {
  const [busy, setBusy] = useState(false)
  const { assignment, request, record, dispatch } = review
  const loaded = latestAssignment(discussion)
  // Only a loaded, matching report can be signed off. Labels in a newer
  // summary must not cause a stale panel to acknowledge the wrong run.
  if (
    !assignment ||
    assignment.id !== loaded?.id ||
    assignment.status !== loaded.status ||
    request.status === 'dismissed' ||
    request.status === 'sending' ||
    request.deciding
  )
    return null
  if (record?.reviewed?.runId === assignment.id)
    return (
      <p className="flex items-center gap-1.5 pb-2 text-xs text-muted-foreground">
        <Check className="size-4" /> Reviewed {new Date(record.reviewed.at).toLocaleString()}
      </p>
    )
  if (!boardReviewDue(assignment, request, record)) return null
  return (
    <div className="space-y-2 pb-3">
      {discussion.run?.id === assignment.id && discussion.run.error && (
        <p className="text-destructive">{discussion.run.error}</p>
      )}
      <p className="text-xs text-muted-foreground">
        Review applies to this Board run only. Nothing is sent to Slack.
      </p>
      <Button
        className="min-h-11 w-full rounded-full"
        variant="outline"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          const { id, expected } = inboxTarget(
            { kind: 'mention', value: request, assignment },
            record,
          )
          await dispatch({
            type: 'inbox.review',
            kind: 'mention',
            id,
            expected,
            runId: assignment.id,
          })
          setBusy(false)
        }}
      >
        <Check /> Mark Board run reviewed
      </Button>
    </div>
  )
}

export function AgentDiscussion({ id, review }: { id: string; review?: Review | undefined }) {
  const [expanded, expand] = useState(false)
  const { data, isError, refetch } = useQuery({
    queryKey: ['discussion', id],
    queryFn: () => api.discussion(id),
  })
  const findings = reports(data)
  const assignment = data && latestAssignment(data)
  const summary =
    assignment?.status === 'completed'
      ? findings.find(({ comment }) => comment.boardRole === 'coordinator')?.comment
      : undefined
  const status =
    assignment?.status === 'running'
      ? assignment.total
        ? 'Working · ' + (assignment.completed ?? 0) + ' of ' + assignment.total
        : 'Working'
      : assignment?.status === 'stopping'
        ? 'Stopping'
        : assignment?.status === 'failed'
          ? 'Run failed'
          : assignment?.status === 'cancelled'
            ? 'Stopped'
            : summary
              ? 'Summary ready'
              : 'On Board'
  return (
    <section aria-label="Private findings" className="border-y py-1 text-sm">
      <button
        type="button"
        className="flex min-h-11 w-full items-center gap-2 text-left"
        aria-label="Agent discussion"
        aria-expanded={expanded}
        onClick={() => expand(!expanded)}
      >
        {findings.length ? (
          <span className="flex shrink-0 -space-x-1.5" aria-hidden>
            {findings.map(({ comment, id, name }) => (
              <Person key={comment.id} id={id} name={name} size="size-6 ring-2 ring-background" />
            ))}
          </span>
        ) : (
          <UsersRound className="size-4 shrink-0" />
        )}
        <span className="flex flex-1 flex-wrap justify-between gap-x-2">
          <span className="font-medium">Agent discussion</span>
          <span className="text-xs leading-5 text-muted-foreground">{status}</span>
        </span>
        <ChevronDown
          className={'size-4 shrink-0 text-muted-foreground' + (expanded ? ' rotate-180' : '')}
        />
      </button>
      {!expanded && summary && (
        <p className="pb-2" dir="auto">
          {commentText(summary)}
        </p>
      )}
      {expanded && (
        <div className="space-y-3 pt-1 pb-3">
          {isError ? (
            <Button variant="outline" onClick={() => void refetch()}>
              Retry loading findings
            </Button>
          ) : !data ? (
            <LoaderCircle
              aria-label="Loading discussion"
              className="size-4 motion-safe:animate-spin"
            />
          ) : findings.length ? (
            <>
              <p className="text-xs text-muted-foreground">These reports stay private.</p>
              {findings.map(({ comment, id, name }) => (
                <div key={comment.id} className="flex items-start gap-2">
                  <Person id={id} name={name} />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">
                      {name}
                      {comment.boardRole === 'coordinator' && (
                        <span className="text-xs text-muted-foreground"> · Summary</span>
                      )}
                    </p>
                    <Suspense fallback={<p>{commentText(comment)}</p>}>
                      <CommentBody comment={comment} post={data} />
                    </Suspense>
                  </div>
                </div>
              ))}
            </>
          ) : (
            <p className="text-muted-foreground">
              {data.running
                ? 'Waiting for the first report.'
                : 'No delegation reports for the current discussion.'}
            </p>
          )}
        </div>
      )}
      {review && data && !isError && <BoardReview review={review} discussion={data} />}
    </section>
  )
}
