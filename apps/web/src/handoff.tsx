import { createContext, useContext, useState } from 'react'
import { ArrowUpRight, UsersRound } from 'lucide-react'
import type { ProjectKey, Workspace } from '@piteser/core'
import { Button } from '@piteser/ui'
import { Delegation } from './delegation.tsx'
import type { Dispatch } from './tools.tsx'

export const OpenBoard = createContext<((id: string) => void) | null>(null)

// A draft belongs to a single mention or assistant proposal. Refreshes and
// concurrent devices open its existing post instead of duplicating the work.
export function Handoff({
  state,
  dispatch,
  draft,
  keepDraft = false,
}: {
  state: Workspace
  dispatch: Dispatch
  draft: {
    id: string
    title: string
    body: string
    specialistIds?: string[]
    project?: ProjectKey | undefined
  }
  keepDraft?: boolean
}) {
  const open = useContext(OpenBoard)
  const [review, setReview] = useState(false)
  const post = state.discussions.find((item) => item.id === draft.id)
  if (!open) return null
  if (post && !review) {
    return keepDraft ? (
      <p className="text-xs text-muted-foreground">
        Work is on the Board. Your Slack draft is still here.
      </p>
    ) : (
      <Button className="h-11 rounded-full" variant="outline" onClick={() => open(post.id)}>
        {post.running ? 'Follow work on Board' : 'Open on Board'} <ArrowUpRight />
      </Button>
    )
  }
  return (
    <>
      <Button className="h-11 rounded-full" variant="outline" onClick={() => setReview(true)}>
        <UsersRound /> {draft.specialistIds ? 'Review team' : 'Delegate on Board'}
      </Button>
      {review && (
        <Delegation
          state={state}
          dispatch={dispatch}
          draft={draft}
          close={() => setReview(false)}
          onStarted={(id) => {
            if (!keepDraft) open(id)
          }}
        />
      )}
    </>
  )
}
