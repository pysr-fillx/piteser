import type { Agent } from '@piteser/agent'
import { createChannelHandler } from '../../apps/bot/src/channels/handler.ts'
import { identity } from '../fixture.ts'
import {
  privateScheduleTeam,
  workflowBrief,
  workflowDiscussionId,
  type Command,
} from '@piteser/core'

// Exercise the demo's real Inbox and Board paths. Manual checks keep the
// original weekly timer and its wall-clock timestamps intact.
export const incidentTask = 'Collect the latest FillX error samples'

// A later command and a successful send in the same DM must leave the
// first, uncertain attempt available for its own delivery check.
export async function seedDirectMessages(agent: Agent) {
  const receive = createChannelHandler(agent)
  const slack = {
    source: 'slack',
    account: [identity.teamId, identity.appId, identity.ownerId],
    conversation: ['DDM', '1798506032.000001'],
  } as const
  const telegram = {
    source: 'telegram',
    account: ['42', '101'],
    conversation: ['101', 'main'],
  } as const
  for (const [destination, deliveryId, text, result] of [
    [slack, 'report', 'ask Did yesterday’s FillX export finish?', 'unknown'],
    [slack, 'check', 'task Verify the FillX export timestamps', undefined],
    [slack, 'follow', 'ask Did yesterday’s checks finish?', 'sent'],
    [telegram, 'daily', 'ask Summarize yesterday’s handoff', 'sent'],
    [telegram, 'review', 'task Review the Coinbase settlement window', undefined],
  ] as const) {
    await receive({ ...destination, deliveryId, text }, undefined, (observe) => {
      if (result) {
        observe('sending')
        observe(result)
      }
    })
  }
}

export async function seedDeliveryReviews(
  agent: Agent,
  command: (input: Command) => Promise<unknown>,
) {
  const timeZone = 'Asia/Bangkok'
  for (const { title, project, specialist, trigger, finish } of [
    {
      title: 'FillX incident review',
      project: 'fillx',
      specialist: 'fillx-engineer',
      trigger: { kind: 'event', event: 'task.failed' },
      finish: 'Separate load balancer and backend errors in the same interval.',
    },
    {
      title: 'Coinbase payback check',
      project: 'cashmine',
      specialist: 'cashmine-engineer',
      trigger: { kind: 'time', cadence: 'weekdays', weekday: 1, at: '15:15', timeZone },
      finish: 'Identify any date gaps in the sample commission statement.',
    },
    {
      title: 'NEP2 price coverage',
      project: 'nep2',
      specialist: 'reviewer',
      trigger: { kind: 'time', cadence: 'daily', weekday: 1, at: '08:30', timeZone },
      finish: 'List assets missing a fresh sample quote.',
    },
  ] as const) {
    await command({
      type: 'workflow.create',
      definition: {
        title,
        brief: 'Review the local demo data only.',
        finish,
        project,
        inputs: [],
        specialistIds: [specialist],
      },
    })
    const job = agent.store.list('workflow').find((item) => item.title === title)!
    await command({
      type: 'schedule.create',
      workflowId: job.id,
      workflowVersion: job.version,
      privateRun: privateScheduleTeam(job, agent.snapshot()),
      trigger,
    })
  }
  // Use an ordinary failed assignment to fire the event rule. The observer
  // waits for its actual Board run, which owns a separate receipt.
  const review = Promise.withResolvers<string>()
  const off = agent.store.subscribe(({ type, id }) => {
    if (type === 'discussion.completed' || type === 'discussion.failed') {
      if (agent.store.read('discussion', id)?.title === 'FillX incident review')
        review.resolve(type)
    }
    if (type === 'task.reported') review.reject(new Error('Expected a simulated task failure.'))
  })
  try {
    await command({
      type: 'task.delegate',
      title: incidentTask,
      botId: 'fillx-engineer',
      project: 'fillx',
    })
    if ((await review.promise) !== 'discussion.completed')
      throw new Error('The simulated incident review failed.')
  } finally {
    off()
  }
  const title = 'Weekly delivery review'
  await command({
    type: 'workflow.create',
    definition: {
      title,
      brief: 'Compare delivery times for the weekly digest.',
      finish: 'Summarize delays and missing reports.',
      inputs: ['Week'],
      specialistIds: ['planner', 'reviewer'],
    },
  })
  const workflow = agent.store.list('workflow').find((job) => job.title === title)!
  await command({
    type: 'schedule.create',
    workflowId: workflow.id,
    workflowVersion: workflow.version,
    trigger: { kind: 'time', cadence: 'weekly', weekday: 1, at: '09:00', timeZone },
  })
  const schedule = agent.store.list('schedule').find((item) => item.workflowId === workflow.id)!
  const monday = new Intl.DateTimeFormat('en-GB', { timeZone, dateStyle: 'medium' })
  async function prepare(weeksBeforeNextCheck: number) {
    await command({ type: 'schedule.prepare', id: schedule.id, expected: schedule.version })
    const draft = agent.store.list('question').find((item) => item.scheduleId === schedule.id)!
    const start = schedule.nextAt! - weeksBeforeNextCheck * 7 * 86400000
    await command({
      type: 'question.answer',
      id: draft.id,
      expected: draft.version,
      answers: ['Starting ' + monday.format(start)],
    })
    return agent.store.read('question', draft.id)!
  }

  const previous = await prepare(2)
  const id = workflowDiscussionId(previous.id)
  const finished = Promise.withResolvers<string>()
  const detach = agent.store.subscribe((event) => {
    if (
      event.id === id &&
      ['discussion.completed', 'discussion.failed', 'discussion.cancelled'].includes(event.type)
    )
      finished.resolve(event.type)
  })
  try {
    await command({
      type: 'workflow.start',
      id: previous.id,
      expected: previous.version,
      reviewedBrief: workflowBrief(previous),
      coordinator: agent.store.read('bot', 'piteser')!,
      specialists: workflow.specialistIds.map((id) => agent.store.read('bot', id)!),
      repositories: workflow.specialistIds.map(() => []),
    })
    if ((await finished.promise) !== 'discussion.completed')
      throw new Error('The demo delivery review did not complete.')
  } finally {
    detach()
  }

  // Leave the current week ready for the paired reviewer. A second start
  // would turn this into another completed job and clear the Inbox.
  await prepare(1)
}
