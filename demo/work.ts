import type { EventRef, Work, WorkDefinition } from '@piteser/core/work'
import { EventStore } from '../apps/bot/src/store.ts'
import { readJournal } from '../apps/web/server/read.ts'
import { identity } from './fixture.ts'

// Use the same journal references and owner commands as the dashboard.
const slack = (number: number): EventRef => ({
  source: 'slack',
  accountId: identity.teamId + ':' + identity.appId,
  eventId: 'EvSample' + number,
})
const telegram = (number: number): EventRef => ({
  source: 'telegram',
  accountId: '12',
  eventId: String(number),
})
const local = (source: 'manual' | 'timer', number: number): EventRef => ({
  source,
  accountId: 'local',
  eventId: 'sample-' + source + '-' + number,
})

export function seedWork(directory: string, now: number) {
  let step = 0
  let timestamp = now
  const store = new EventStore(directory, () => timestamp)
  const commandId = () => '1d295c70-1337-4116-931d-' + String(++step).padStart(12, '0')
  function create(
    age: number,
    origin: EventRef,
    title: string,
    project: string,
    priority: WorkDefinition['priority'],
    objective: string,
    criteria: string[],
    state?: Work['state'],
  ) {
    timestamp = now - age * 60_000
    const id = store.saveWork({
      action: 'create',
      commandId: commandId(),
      origin,
      request: title,
      definition: {
        title,
        priority,
        objective,
        project,
        owner: 'Alex Morgan',
        acceptanceCriteria: criteria,
      },
    })
    let version = 1
    const target = () => ({ id, commandId: commandId(), version: version++ })
    if (state) store.saveWork({ ...target(), action: 'transition', state })
    return {
      link(origin: EventRef, description?: string) {
        store.saveWork({
          ...target(),
          action: 'link',
          origin,
          link: description ? { role: 'request', description } : { role: 'context' },
        })
      },
      resolveOriginal(status: 'fulfilled' | 'withdrawn') {
        const request = readJournal(directory, (db) =>
          db
            .prepare(`
          SELECT id,version FROM work_requests WHERE workId=? ORDER BY id LIMIT 1`)
            .get(id),
        )
        if (!request) throw new Error('Missing example request')
        store.saveRequest({
          commandId: commandId(),
          id: Number(request.id),
          version: Number(request.version),
          action: 'transition',
          status,
        })
        version++
      },
    }
  }
  try {
    create(
      118,
      local('timer', 7),
      'Collect weekly support themes',
      'Support',
      'low',
      'Group feedback by recurring issue.',
      ['List the three most frequent topics.'],
      {
        status: 'cancelled',
        reason: 'The support team already included these in the weekly digest.',
      },
    ).resolveOriginal('withdrawn')
    create(
      67,
      local('manual', 4),
      'Update the navigation release notes',
      'Release',
      'normal',
      'Document the new sidebar shortcuts.',
      ['Include desktop and mobile behavior.'],
      {
        status: 'completed',
        summary: 'Updated both sections of the release notes.',
        evidence: 'Reviewed the desktop and mobile sections of the release draft.',
      },
    ).resolveOriginal('fulfilled')
    create(
      28,
      slack(332),
      'Invite support to the walkthrough',
      'Launch',
      'low',
      'Make sure support can join the product demo.',
      ['Confirm the walkthrough time with the team.'],
    )
    create(
      23,
      slack(337),
      'Summarize the pilot feedback',
      'Research',
      'normal',
      'Identify recurring concerns from the pilot.',
      ['List the top issues and include examples.'],
      { status: 'active' },
    )
    create(
      14,
      slack(346),
      'Check trial conversion',
      'Growth',
      'high',
      'Compare trial conversion with the previous week.',
      ['Use the same signup window for both cohorts.'],
      { status: 'waiting', reason: 'Waiting for the latest signup export.' },
    )
    create(
      10,
      slack(348),
      'Prepare the launch checklist',
      'Launch',
      'normal',
      'Review the checklist for Friday’s launch.',
      ['Identify anything still missing.'],
      {
        status: 'completed',
        summary: 'The release checklist is ready for the launch meeting.',
        evidence: 'The checklist covers QA, rollout and communications.',
      },
    )
    create(
      7,
      slack(351),
      'Confirm staging readiness',
      'Release',
      'urgent',
      'Check whether the staging build can ship today.',
      ['Confirm the QA sign-off.', 'Verify all required checks passed.'],
      { status: 'waiting', reason: 'QA is testing the final build.' },
    ).link(local('timer', 3))
    create(
      4,
      telegram(3),
      'Add sign-in to the product demo',
      'Launch',
      'normal',
      'Include the new sign-in flow in the next walkthrough.',
      ['Record a complete sign-in on mobile.'],
    )
    const review = create(
      17,
      slack(342),
      'Review the onboarding flow',
      'Design',
      'high',
      'Review the welcome screen and navigation before the mobile rollout. Share the findings with the design team.',
      [
        'Check the welcome screen on desktop and mobile.',
        'Document any navigation issues and suggested fixes.',
      ],
      { status: 'active' },
    )
    timestamp = now - 6 * 60_000
    review.link(slack(354), 'Give feedback on the new navigation.')
    review.link(local('manual', 2), 'Follow up with Maya about the onboarding flow.')
    timestamp = now - 3 * 60_000
    review.resolveOriginal('fulfilled')
    timestamp = now - 2 * 60_000
    review.link(telegram(4))
    timestamp = now
    review.link(slack(360))
    store.saveRequest({
      action: 'create',
      commandId: commandId(),
      origin: slack(333),
      description: 'Try shorter navigation labels on mobile',
      expectedResponse:
        'Share a screenshot of the shorter labels and flag any that still wrap on a small screen.',
    })
  } finally {
    store.close()
  }
}
