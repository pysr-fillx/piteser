import {
  brief,
  inboxKey,
  inboxTarget,
  type InboxFocus,
  type Question,
  type Turn,
  type Workspace,
} from '@piteser/core'
import { parseReview } from '@piteser/core/operations/review'
import { Panel } from '@piteser/ui'
import { api, queries, refresh } from './api.ts'
import { Delegation } from './delegation.tsx'
import { DirectReplyReview, resolveDelivery, type DeliveryPanel } from './delivery-review.tsx'
import { Brief } from './workflows.tsx'
import type { Dispatch } from './tools.tsx'

export type WorkPanel =
  | DeliveryPanel
  | { kind: 'question'; question: Question }
  | { kind: 'draft'; thread: string; draft: NonNullable<Turn['boardDraft']> }
type Destination = WorkPanel | { kind: 'inbox'; focus: InboxFocus } | { kind: 'board'; id: string }

// Only select from the paired host's current records. A link never supplies
// text, a decision, team members or permissions to an editor.
export async function resolveReview(hash: string): Promise<Destination | undefined> {
  const target = parseReview(hash)
  if (!target) return
  await refresh()
  const state = queries.getQueryData<Workspace>(['workspace'])
  if (!state || queries.getQueryState(['workspace'])?.error) return
  if (target.kind === 'delivery') return resolveDelivery(target)
  if (target.kind === 'discussion') {
    if (
      state.discussions.some(
        (p) => p.id === target.id && p.assignment?.id === target.run && !p.fromSlack,
      )
    )
      return { kind: 'board', id: target.id }
    return
  }
  if (target.kind === 'question') {
    const question = state.questions?.find(
      (q) => q.id === target.id && q.version === target.version && q.expiresAt > Date.now(),
    )
    return question ? { kind: 'question', question } : undefined
  }
  if (target.kind === 'draft') {
    if (
      state.discussions.some((p) => p.id === target.id) ||
      !state.threads.some((t) => t.id === target.thread && t.source === 'web')
    )
      return
    const thread = await api.thread(target.thread)
    const draft = thread.turns.find((t) => t.id === target.entry)?.boardDraft
    if (thread.id === target.thread && draft?.id === target.id)
      return { kind: 'draft', thread: thread.id, draft }
    return
  }
  const { decisions, snoozed, records } = brief(state)
  const item = [...decisions, ...snoozed].find(
    (i) => i.kind === target.kind && i.value.id === target.id,
  )
  if (
    !item ||
    item.value.createdAt !== target.createdAt ||
    inboxTarget(item, records.get(inboxKey(item))).expected !== target.expected
  )
    return
  return { kind: 'inbox', focus: { kind: item.kind, id: item.value.id } }
}

export function WorkReview({
  selection,
  state,
  dispatch,
  close,
  openBoard,
}: {
  selection: WorkPanel
  state: Workspace
  dispatch: Dispatch
  close: () => void
  openBoard: (id: string) => void
}) {
  if (selection.kind === 'delivery')
    return <DirectReplyReview selection={selection} dispatch={dispatch} close={close} />
  if (selection.kind === 'question') {
    const { question } = selection
    return (
      <Brief
        questionId={question.id}
        job={question.workflow}
        state={state}
        dispatch={dispatch}
        close={close}
      />
    )
  }
  if (
    state.discussions.some((p) => p.id === selection.draft.id) ||
    !state.threads.some((t) => t.id === selection.thread)
  ) {
    return (
      <Panel title="Brief changed" close={close}>
        This team proposal is no longer pending.
      </Panel>
    )
  }
  return (
    <Delegation
      state={state}
      dispatch={dispatch}
      draft={selection.draft}
      close={close}
      onStarted={openBoard}
    />
  )
}
