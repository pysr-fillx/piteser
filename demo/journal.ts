import { createIngestor } from '@piteser/core'
import { awsStreams, type AwsDetails, type AwsKind } from '@piteser/core/aws'
import type { GitHubDetails, GitHubKind } from '@piteser/core/github'
import { receiver } from '@piteser/slack'
import { normalize as telegram } from '@piteser/telegram'
import { EventStore } from '../apps/bot/src/store.ts'
import { identity, message } from './fixture.ts'

export const labels = {
  UOWNER: 'Alex Morgan',
  UMAYA: 'Maya Chen',
  UNOAH: 'Noah Brooks',
  UJUNE: 'June Taylor',
  USAM: 'Sam Rivera',
  UIRA: 'Ira Patel',
  CDESIGN: 'design',
  CPRODUCT: 'product',
  CENGINEERING: 'engineering',
  CLAUNCH: 'launch',
  UBOT: 'Piteser',
  'bot:12': 'Piteser',
  'topic:7': 'Planning',
}

const slackNotes = [
  {
    user: 'UMAYA',
    channel: 'CDESIGN',
    text: 'The updated *onboarding mockups* are ready for review.\n• Try the new welcome screen.\n• Share feedback with <@UIRA> in <#CDESIGN>.',
    file: 'Onboarding-mockups.png',
  },
  { text: 'Please keep the research links together for Monday.' },
  { text: 'Which milestones are left for this release?' },
  {
    user: 'UJUNE',
    channel: 'CPRODUCT',
    text: 'I added the customer interviews to the research doc.',
  },
  { text: 'Let’s move the team sync to 3 PM tomorrow.' },
  { text: 'Sharing the latest version of the project brief.', file: 'Project-brief.pdf' },
  { user: 'UIRA', channel: 'CDESIGN', text: 'Any thoughts on the new navigation?' },
  { text: 'Can you pull together the notes from our planning session?' },
  { text: 'Do we have sign-off on the new empty states?' },
  {
    user: 'UNOAH',
    channel: 'CENGINEERING',
    text: 'The staging build passed all checks. Can we ship it today?',
  },
  { text: 'I’ll take the first half of the customer walkthrough.' },
  { text: 'The last two translations are in.' },
  {
    user: 'USAM',
    channel: 'CLAUNCH',
    text: 'Here’s the launch checklist for Friday.',
    file: 'Launch-checklist.pdf',
  },
  { text: 'Please add the accessibility review to the agenda.' },
  { text: 'Can you find the latest conversion numbers?' },
  { user: 'UJUNE', channel: 'CPRODUCT', text: 'The beta group has access now.' },
  { text: 'Let’s keep the desktop and mobile releases together.' },
  { text: 'Do the keyboard shortcuts work in the new sidebar?' },
  { user: 'UMAYA', channel: 'CDESIGN', text: 'Could we review the onboarding flow together?' },
  { text: 'Remember to post the handoff in the project channel.' },
  { text: 'The updated screenshots look good to me.' },
  { user: 'USAM', channel: 'CLAUNCH', text: 'Let’s share the results after the team sync.' },
  { text: 'Did anyone record the product demo?' },
  { text: 'Here are my notes from the pilot.', file: 'Pilot-notes.pdf' },
  { user: 'UNOAH', channel: 'CENGINEERING', text: 'The new search filters are on staging.' },
  { text: 'What time is the customer call in Berlin?' },
  { text: 'I left comments on the pricing page.' },
  { user: 'UIRA', channel: 'CDESIGN', text: 'Can we try the shorter labels on mobile?' },
  { text: 'Please invite the support team to the walkthrough.' },
  { text: 'We have three open spots for the next round of interviews.' },
  { user: 'UJUNE', channel: 'CPRODUCT', text: 'The trial now starts when you invite a teammate.' },
  { text: 'I moved the old prototypes into the archive.' },
  { text: 'Let’s start with the sign-in flow at standup.' },
]
const telegramNotes = [
  { minutes: 2950, message_thread_id: 7, text: 'I’ll join the planning call from my phone.' },
  {
    minutes: 1490,
    message_thread_id: 7,
    caption: '📍 The workshop room is booked for Thursday.',
    caption_entities: [
      { type: 'bold', offset: 7, length: 13 },
      { type: 'underline', offset: 35, length: 8 },
    ],
    photo: [{ file_id: 'sample-room', file_size: 189531 }],
  },
  { minutes: 4, text: 'Can you add the new sign-in flow to the demo?' },
  {
    minutes: 2,
    caption: 'I just sent the usability notes.',
    document: {
      file_id: 'sample-notes',
      file_name: 'Usability-notes.pdf',
      mime_type: 'application/pdf',
      file_size: 143610,
    },
  },
  {
    minutes: 1,
    text: '🚀 Mobile review\nThe build is ready for @ira_patel.\n\n• Open /settings/profile on your phone.\n• Check the release notes.\n\nLaunch date: Friday',
    entities: [
      { type: 'italic', offset: 10, length: 6 },
      { type: 'bold', offset: 3, length: 13 },
      { type: 'mention', offset: 40, length: 10 },
      { type: 'code', offset: 60, length: 17 },
      { type: 'text_link', offset: 105, length: 13, url: 'https://example.org/notes' },
      { type: 'spoiler', offset: 134, length: 6 },
    ],
  },
]
const localEvents = [
  ['manual', 1.5, 'Capture feedback from the team review.'],
  ['timer', 2.5, 'Weekly planning reminder'],
  ['manual', 8.5, 'Follow up with Maya about the onboarding flow.'],
  ['timer', 13.5, 'Check the staging build'],
  ['manual', 75, 'Add the navigation changes to the release notes.'],
  ['timer', 120, 'Review the beta feedback'],
  ['manual', 1500, 'Send the revised agenda before the workshop.'],
  ['timer', 2880, 'Collect weekly support themes'],
] as const

const sha = 'a731fe89cb8f2862b592644c45d8d4bd28bc7890'
const activity: [number, string, GitHubKind, string, string, GitHubDetails][] = [
  [
    6,
    'web',
    'deployment',
    'ship[bot]',
    'Production rollout completed',
    { action: 'success', environment: 'production', ref: 'main', sha },
  ],
  [9, 'web', 'release', 'maya', 'Faster project search', { action: 'published', ref: 'v2.8.0' }],
  [
    10,
    'web',
    'workflow',
    'noah',
    'Build and test',
    { action: 'success', ref: 'main', sha, attempt: 1 },
  ],
  [
    12,
    'web',
    'pull_request',
    'noah',
    'Keep search filters across page reloads\n\nRestores the active project and search terms on refresh.',
    { action: 'merged', number: 42, ref: 'save-filters', base: 'main', labels: ['search'], sha },
  ],
  [
    15,
    'web',
    'review',
    'maya',
    'Verified on desktop and mobile.',
    { action: 'approved', number: 42, sha },
  ],
  [
    24,
    'services',
    'issue',
    'june',
    'Retry interrupted imports',
    { action: 'opened', number: 17, assignees: ['sam'], labels: ['reliability'] },
  ],
  [
    37,
    'web',
    'commit',
    'noah',
    'Persist the project filter in the URL',
    { action: 'committed', ref: 'save-filters', sha },
  ],
  [
    48,
    'services',
    'comment',
    'sam',
    'The import worker can resume from the last batch.',
    { action: 'commented', number: 16 },
  ],
  [
    126,
    'services',
    'workflow',
    'sam',
    'Integration tests',
    { action: 'failure', ref: 'retry-imports', attempt: 1 },
  ],
  [180, 'web', 'branch', 'GitHub', 'save-filters', { action: 'created', ref: 'save-filters', sha }],
  [1490, 'web', 'tag', 'GitHub', 'v2.7.0', { action: 'created', ref: 'v2.7.0' }],
]

const cloud: [number, AwsKind, string, string, AwsDetails][] = [
  [
    12,
    'aws_session',
    'Morgan',
    'StartSession',
    { service: 'ssm.amazonaws.com', action: 'StartSession', resources: ['i-demo-worker'] },
  ],
  [
    15,
    'aws_ecs',
    'ecs.amazonaws.com',
    'Service api reached a steady state',
    { service: 'ecs.amazonaws.com', action: 'Service event', resources: ['demo', 'api'] },
  ],
  [
    22,
    'aws_alarm',
    'cloudwatch.amazonaws.com',
    'Worker queue depth',
    {
      service: 'cloudwatch.amazonaws.com',
      action: 'StateUpdate',
      status: 'ALARM',
      resources: ['Worker queue depth'],
    },
  ],
  [
    32,
    'aws_api',
    'Release bot',
    'UpdateService',
    { service: 'ecs.amazonaws.com', action: 'UpdateService', readOnly: false, resources: ['api'] },
  ],
]

// Synthetic receipts use the real routers and writer in a temporary directory.
// Timestamps are supplied by the scenario so identical inputs yield identical rows.
export async function seedJournal(directory: string, now: number) {
  let received = now
  const store = new EventStore(directory, () => received)
  const sink = createIngestor(store.append)
  const receive = receiver(identity, sink.ingest, () => {
    throw new Error('Sample delivery failed')
  })
  try {
    const accountId = '123456789012'
    const channelId = 'us-east-1'
    const database = '57b81342-6720-42bb-8b3a-1dc6c573e11f'
    for (const [minutes, id, title, body, item] of [
      [
        7,
        '6c57a461-4128-4980-b775-77ee9a48d40c',
        'Prepare the mobile walkthrough',
        'Status: In review\n☑ Record the sign-in flow\n☐ Add captions',
        true,
      ],
      [
        20,
        '3df1f88a-2640-49ba-b49a-abd0bc94b771',
        'Research notes',
        'Three participants tried the new search.\n• Keep recent results within reach.\n• Make the clear button easier to find.',
        false,
      ],
      [
        1450,
        'edd718ca-4194-4d2c-83bc-d6ef17d02f42',
        'Review keyboard navigation',
        'Status: Done\nChecked focus order in the release preview.',
        true,
      ],
    ] as const) {
      received = now - minutes * 60_000
      const root = item ? database : id
      const name = item ? 'Launch tasks' : title
      store.checkpoints('notion').write('sample', root, 'target', {
        name,
        type: item ? 'database' : 'page',
        status: 'ok',
        checked: now - 60_000,
      })
      sink.ingest({
        source: 'notion',
        accountId: 'sample',
        channelId: root,
        kind: item ? 'notion_item' : 'notion_page',
        eventId: 'sample-' + minutes,
        threadId: id,
        messageId: id,
        senderId: 'UMAYA',
        senderLabel: labels.UMAYA,
        senderKind: 'human',
        occurredAt: received,
        text: title + '\n' + body,
        notion: item ? { title, database: name, dataSource: 'Milestones' } : { title },
        attachments: [],
      })
    }
    for (const stream of Object.keys(awsStreams)) {
      store.checkpoints('aws').write(accountId, channelId, 'demo/' + stream, {
        at: now - 60_000,
        checked: now - 60_000,
        status: stream === 'insight' ? 'denied' : 'ok',
      })
    }
    for (const [minutes, kind, senderId, text, aws] of cloud) {
      received = now - minutes * 60_000
      sink.ingest({
        source: 'aws',
        accountId,
        channelId,
        kind,
        senderId,
        text,
        aws,
        eventId: 'sample-' + minutes,
        messageId: String(minutes),
        threadId: aws.service,
        senderKind: 'system',
        occurredAt: received,
        attachments: [],
      })
    }
    // A second organization has a same-named repository with no recent events.
    store.checkpoints('github').write('github.com', 'Northwind/web', '3:issues', { at: now })
    for (const [minutes, repo, kind, senderId, text, github] of activity) {
      received = now - minutes * 60_000
      sink.ingest({
        source: 'github',
        accountId: 'github.com',
        channelId: 'studio/' + repo,
        kind,
        eventId: 'sample-' + minutes,
        messageId: String(minutes),
        threadId: github.number ? '#' + github.number : kind + ':' + minutes,
        senderId,
        senderKind: senderId === 'GitHub' ? 'system' : senderId.endsWith('[bot]') ? 'bot' : 'human',
        occurredAt: received,
        text,
        github,
        attachments: [],
      })
    }
    for (const [index, [source, minutes, text]] of localEvents.entries()) {
      received = now - minutes * 60_000
      store.appendLocal(source, 'sample-' + source + '-' + index, text)
    }
    received = now
    store.schedule(
      'b010e787-8bb7-42bf-9cc5-4b468c581e44',
      'Check in after the design review',
      30 * 60,
    )
    for (const [index, { minutes, ...content }] of telegramNotes.entries()) {
      const i = index + 1
      received = now - minutes * 60_000
      sink.ingest(
        telegram(12, 42, {
          update_id: i,
          message: {
            message_id: i,
            date: Math.floor(received / 1000),
            chat: { type: 'private', id: 42 },
            from: {
              id: 42,
              is_bot: false,
              first_name: 'Alex',
              last_name: 'Morgan',
              username: 'alex_morgan',
            },
            ...content,
          },
        }),
      )
    }
    for (let seq = 1; seq <= 360; seq++) {
      // Keep the latest hour dense, with older receipts for each range filter.
      const age = 360 - seq
      const minutes = age < 60 ? age : 60 + (age - 60) * 150
      received = now - minutes * 60_000
      const { user, channel, text, file } = slackNotes[age % slackNotes.length]!
      const fields = user
        ? {
            type: 'app_mention',
            channel,
            channel_type: 'channel',
            user,
            text: '<@UBOT> ' + text,
          }
        : { text }
      await receive({
        type: 'events_api',
        body: message(
          {
            ...fields,
            ts: (received / 1000).toFixed(6),
            // Two design mentions reply to the review request 18 minutes ago.
            ...((age === 0 || age === 6) && { thread_ts: ((now - 18 * 60_000) / 1000).toFixed(6) }),
            ...(file && {
              files: [
                {
                  mode: 'hosted',
                  id: 'F' + seq,
                  user: user ?? identity.ownerId,
                  name: file,
                  mimetype: file.endsWith('.png') ? 'image/png' : 'application/pdf',
                  size: 203400,
                },
              ],
            }),
          },
          { event_id: 'EvSample' + seq },
        ),
        async ack() {},
      })
    }
  } finally {
    store.close()
  }
}
