import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, LoaderCircle, UsersRound } from 'lucide-react'
import type { Discussion } from '@piteser/core'
import { Button } from '@piteser/ui'
import { api } from './api.ts'
import { CommentBody, commentText } from './board.tsx'
import { participantId, Person } from './invite.tsx'

// Only the current assignment belongs to this summary. A failed or superseded
// run must not inherit the coordinator's answer from an earlier discussion.
function reports(discussion?: Discussion) {
  const run = discussion?.run
  if (!run?.delegation || !discussion) return []
  const team = [...run.delegation.specialists, run.delegation.coordinator]
  return discussion.comments.flatMap((comment) =>
    comment.runId === run.id && comment.boardRole && comment.author
      ? [{ comment, id: participantId(comment.author, team), name: comment.author.name }]
      : [],
  )
}

export function AgentDiscussion({ id }: { id: string }) {
  const [expanded, expand] = useState(false)
  const { data, isError, refetch } = useQuery({
    queryKey: ['discussion', id],
    queryFn: () => api.discussion(id),
  })
  const findings = reports(data)
  const summary =
    data?.run?.status === 'completed'
      ? findings.find(({ comment }) => comment.boardRole === 'coordinator')?.comment
      : undefined
  const status = data?.running
    ? 'Working'
    : data?.run?.status === 'failed'
      ? 'Run failed'
      : data?.run?.status === 'cancelled'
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
                    <CommentBody comment={comment} />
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
    </section>
  )
}
