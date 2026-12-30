import { timelineRun, type Task } from '@piteser/core'
import { callLimit, type AgentExecution } from '@piteser/core/operations/agents'
import type { WorkItem } from '@piteser/core/operations/work'
import type { Store } from '../../store.ts'
import { recentClassifications } from '../classifications.ts'
import { ownership, workRefOf } from '../ownership.ts'

// Restrict executions to the Work projection first. In particular, a saved
// Slack Board run from another installation must never reappear via Agents.
export function recentCalls(store: Store, person: string, work: WorkItem[], tasks: Task[]) {
  const owners = ownership(store, work)

  // Before calls carried botId, the task run's immutable recipient snapshot
  // can still prove identity. Never infer it from current ownership or names.
  const retained = new Map<string, string>()
  for (const task of tasks) {
    for (const run of [task.work, ...(task.workHistory ?? [])])
      if (run?.bot.id === person) retained.set(run.id, task.id)
  }
  const rows = store.db
    .prepare(`
    SELECT data FROM execution
    WHERE (kind='task' AND run IN (SELECT value FROM json_each(?)))
      OR EXISTS (SELECT 1 FROM json_each(data, '$.calls') WHERE value ->> 'botId' = ?)
    ORDER BY revision DESC
  `)
    .iterate(JSON.stringify([...retained.keys()]), person)
  const recent: AgentExecution[] = []
  runs: for (const row of rows) {
    const run = timelineRun.parse(JSON.parse(String(row.data)))
    const item = owners.execution(run.kind, run.id, run.runId)
    if (!item) continue
    for (let index = run.calls.length - 1; index >= 0; index--) {
      const call = run.calls[index]!
      if (
        call.botId
          ? call.botId !== person
          : run.kind !== 'task' || retained.get(run.runId) !== run.id
      )
        continue
      recent.push({
        revision: run.revision,
        runId: run.runId,
        index,
        work: workRefOf(item),
        title: item.title,
        call,
      })
      if (recent.length === callLimit) break runs
    }
  }
  if (person !== 'piteser') return recent
  for (const entry of recentClassifications(store, work, callLimit))
    recent.push({ ...entry, index: 0, title: 'Slack routing' })
  return recent.sort((a, b) => b.revision - a.revision).slice(0, callLimit)
}
