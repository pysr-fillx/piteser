import type { WorkItem, WorkRef } from '@piteser/core/operations/work'
import type { Store } from '../store.ts'
import { scopedTurns, turnIntake } from './turn.ts'

export const scopeKey = (kind: string, id: string) => kind + ':' + id
const turnKey = (thread: string, entry: string) => JSON.stringify([thread, entry])
export const workRefOf = ({ kind, id }: WorkItem): WorkRef => ({ kind, id })
type Origin = { work: WorkItem; intake: ReturnType<typeof turnIntake> }

// Resolve each turn's recorded owner within the current viewer's projection.
// The displayed Intake link and the current thread alias can both change
// without changing ownership of a single historical action or model call.
export function ownership(store: Store, items: WorkItem[]) {
  const targets = new Map<string, WorkItem>()
  const turns = new Map<string, WorkItem>()
  const approvals = new Map<string, Origin>()
  const questions = new Map<string, Origin>()
  for (const item of items) {
    targets.set(scopeKey(item.kind, item.id), item)
    for (const alias of item.aliases) {
      if (alias.kind !== 'thread') targets.set(scopeKey(alias.kind, alias.id), item)
    }
  }
  for (const row of scopedTurns(store)) {
    const kind = row.owner_kind ?? 'thread'
    const work = targets.get(scopeKey(kind, row.owner_id ?? row.thread))
    if (work?.kind !== kind || work.source !== row.source) continue
    turns.set(turnKey(row.thread, row.entry), work)
    if (row.approval) approvals.set(row.approval, { work, intake: turnIntake(row) })
    if (row.question) questions.set(row.question, { work, intake: turnIntake(row) })
  }
  function turn(thread: string, entry: string) {
    return turns.get(turnKey(thread, entry))
  }
  function execution(kind: string, id: string, run: string) {
    return kind === 'thread' ? turn(id, run) : targets.get(scopeKey(kind, id))
  }
  function reference(kind: string, id: string, run = '') {
    const owner = execution(kind, id, run)
    return owner && workRefOf(owner)
  }
  return { targets, turn, execution, reference, approvals, questions }
}
