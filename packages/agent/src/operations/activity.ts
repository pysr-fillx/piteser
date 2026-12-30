import {
  activityPageSize,
  type ActivityQuery,
  type ActivityEntry,
  type ActivityResult,
} from '@piteser/core/operations/activity'
import { matchesWork } from '@piteser/core/operations/work'
import type { Agent } from '../index.ts'
import { projectWork } from './work.ts'
import { directDelivery } from './work/delivery.ts'
import { recordedEvents } from './events.ts'

function summarize(entries: ActivityEntry[]): ActivityResult['summary'] {
  const runs = entries.flatMap((entry) => (entry.run ? [entry.run] : []))
  const lengths = runs.flatMap(({ startedAt, finishedAt }) =>
    finishedAt !== undefined && finishedAt >= startedAt ? [finishedAt - startedAt] : [],
  )
  const calls = entries.flatMap((entry) =>
    entry.classification ? [entry.classification] : (entry.run?.calls ?? []),
  )
  const metered = calls.flatMap((call) => (call.usage ? [call.usage.total] : []))
  return {
    runs: runs.length,
    failed: runs.filter((run) => run.status === 'failed').length,
    finished: lengths.length,
    meanMs: lengths.length
      ? Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length)
      : undefined,
    calls: calls.length,
    metered: metered.length,
    tokens: metered.reduce((a, b) => a + b, 0),
  }
}

export function readActivity(agent: Agent, input: ActivityQuery): ActivityResult {
  const all = projectWork(agent)
  const { work } = input
  const focus = work && all.find((item) => matchesWork(item, work))
  const entries: ActivityEntry[] = []
  if (!work || focus) {
    for (const { entry } of recordedEvents(
      agent,
      all,
      (item) => (!focus || item === focus) && (!input.source || item.source === input.source),
      input,
    )) {
      // An attempt link must still belong to this work. Never substitute
      // the latest receipt if the original turn was deleted or handed off.
      if (
        input.attempt &&
        (!entry.type.startsWith('delivery.') || entry.intake?.entry !== input.attempt)
      )
        continue
      entries.push(entry)
      if (input.attempt && entry.type === 'delivery.sending') break
      if (entries.length > activityPageSize) break
    }
  }
  const more = entries.length > activityPageSize
  if (more) entries.pop()
  const attempt = input.attempt ? entries[0]?.intake : undefined
  return {
    revision: agent.store.revision,
    selected:
      focus && (!input.attempt || attempt)
        ? {
            kind: focus.kind,
            id: focus.id,
            status: focus.status,
            detail: focus.detail,
            delivery: attempt ? directDelivery(agent.store, attempt, focus.source) : focus.delivery,
            routing:
              focus.kind === 'slack'
                ? focus.facts.find((fact) => fact.name === 'Routing')?.value
                : undefined,
            source: focus.source,
            agents: focus.agents,
            intake: attempt ?? focus.intake,
            automation: focus.automation,
          }
        : null,
    entries,
    next: more ? entries.at(-1)?.revision : undefined,
    summary: summarize(entries),
  }
}
