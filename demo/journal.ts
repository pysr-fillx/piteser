import { createIngestor } from '@piteser/core'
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
