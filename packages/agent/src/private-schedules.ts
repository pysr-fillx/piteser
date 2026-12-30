import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  privateScheduleTeam,
  workflowBrief,
  type PrivateScheduleTeam,
  type Question,
  type Schedule,
  type Workflow,
} from '@piteser/core'
import type { DiscussionBoard } from './board.ts'
import type { Connectors } from './connectors.ts'
import { AgentError, type Store } from './store.ts'

// Only a paired schedule command can pin this exact research plan. Persist
// the comparison key instead of retaining copies of retired roles and paths.
export function privateRuns(
  store: Store,
  specialists: Connectors['specialists'],
  board: DiscussionBoard,
  running: () => number,
) {
  function current(job: Workflow) {
    const team = privateScheduleTeam(job, {
      bots: store.list('bot'),
      projects: store.list('project'),
      ...(specialists ? { specialistScopes: specialists.scopes } : {}),
    })
    if (!team) return
    const key = createHash('sha256')
      .update(JSON.stringify([job.id, job.version, team]))
      .digest('hex')
    return { team, key }
  }

  return {
    approve(job: Workflow, selection: PrivateScheduleTeam) {
      const plan = current(job)
      if (!plan || !isDeepStrictEqual(plan.team, selection))
        throw new AgentError(
          'Review the input-free research workflow, team and repositories again.',
          409,
        )
      return plan.key
    },
    matches(job: Workflow, key: string) {
      return current(job)?.key === key
    },
    start(schedule: Schedule, question: Question) {
      const job = question.workflow
      const plan = current(job)
      if (
        !plan ||
        plan.key !== schedule.privateRunKey ||
        job.id !== schedule.workflowId ||
        job.version !== schedule.workflowVersion ||
        question.scheduleId !== schedule.id ||
        question.scheduleOrigin?.id !== schedule.id ||
        question.scheduleOrigin.version !== schedule.version
      )
        throw new AgentError('Review the scheduled team again.', 409)
      const active = store.db
        .prepare(`
        SELECT 1 FROM entities WHERE kind='discussion'
          AND data->>'workflowId'=? AND data->>'running'=1 LIMIT 1
      `)
        .get(job.id)
      if (active) return 'running' as const
      const { coordinator, specialists: team, repositories } = plan.team
      try {
        // Commit the cursor, check receipt and discussion together. A failed
        // transaction leaves the same timer or event eligible to retry.
        board.fromWorkflow(
          'schedule-run:' + question.id,
          {
            type: 'workflow.start',
            id: question.id,
            expected: question.version,
            reviewedBrief: workflowBrief(question),
            coordinator,
            specialists: team,
            repositories,
          },
          job,
          undefined,
          running(),
          { schedule, scheduleId: schedule.id, scheduleOrigin: question.scheduleOrigin },
        )
        return 'started' as const
      } catch (error) {
        if (error instanceof AgentError && error.status === 429) return 'capacity' as const
        if (error instanceof AgentError && error.status === 422) return 'model' as const
        throw error
      }
    },
  }
}

export type PrivateRuns = ReturnType<typeof privateRuns>
