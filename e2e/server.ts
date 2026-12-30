// A separate executable with no production flag or real accounts. Exercise the
// production HTTP, AG-UI, SQLite and PWA paths through controlled boundaries.
import { EventEmitter, once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { Agent, Store, type Connectors, type Models } from '@piteser/agent'
import { attachmentTypes, type ProjectCheck, type Thread, type Turn } from '@piteser/core'
import { listen } from '../apps/bot/src/http/web.ts'
import { syntheticMentions } from './mention-fixture.ts'
import { syntheticScribe } from './telegram-fixture.ts'
import { syntheticChannels } from './channel-files-fixture.ts'
import { syntheticOperations } from '../demo/operations/seed.ts'
import { createChannelHandler } from '../apps/bot/src/channels/handler.ts'

const failedOnce = new Set<string>()
const checkpoints = new EventEmitter()
const followup = 'New invoice due now\n' + 'x\n\n'.repeat(1325) + 'end'
const models: Models = {
  providers: () => [
    {
      id: 'cod',
      label: 'Codex',
      available: true,
      models: ['gpt-6.3-astra'],
      attachmentTypes: { 'gpt-6.3-astra': [...attachmentTypes] },
      defaultModel: 'gpt-6.3-astra',
    },
    {
      id: 'codeo',
      label: 'Codeo',
      available: process.env.PITESER_TEST_CODEO !== '0',
      models: ['gpt-6.3-astra', 'deepseek-v4-flash', 'claude-haiku-4-5'],
      attachmentTypes: { 'deepseek-v4-flash': ['text/plain', 'text/markdown', 'text/csv'] },
      defaultModel: 'gpt-6.3-astra',
    },
    {
      id: 'claude',
      label: 'Claude Code',
      available: true,
      models: ['claude-opus-5-6'],
      defaultModel: 'claude-opus-5-6',
    },
  ],
  async *generate(
    {
      prompt,
      tasks,
      discussion,
      assignment,
      bot,
      attachments,
      memories,
      patchRequest,
      slackDecision,
      slackBrief,
    },
    signal,
  ) {
    if (slackDecision) {
      const intent = prompt.includes('readiness')
        ? 'readiness'
        : prompt.includes('investigate')
          ? 'investigate'
          : prompt.includes('implement')
            ? 'implement'
            : prompt.includes('Thanks for the update')
              ? 'ignore'
              : 'review'
      yield JSON.stringify({ intent })
      return
    }
    if (patchRequest) {
      yield JSON.stringify({
        finding: 'The digest was scheduled for Tuesday.',
        evidence: 'The day is set in send.mjs:1.',
        edits: [{ file: 'send.mjs', before: "'Tue'", after: "'Mon'" }],
      })
      return
    }
    if (attachments?.length) {
      yield (
        (discussion?.name ?? bot?.name ?? 'Piteser') +
        ' received ' +
        attachments
          .map(({ attachment, bytes }) => attachment.name + ' (' + bytes.length + ' bytes)')
          .join(', ') +
        '.'
      )
      return
    }
    if (slackBrief === 'investigate' && bot?.coordinator) {
      yield JSON.stringify({
        summary: 'The private team checked the API.',
        reply: 'GET /user/demo returns the account status.',
      })
      return
    }
    if (discussion) {
      const { comments, replyTo, post } = JSON.parse(prompt) as {
        comments: { id: string; author: string }[]
        replyTo: string
        post: { id: string; title: string }
      }
      const previous = comments.find((comment) => comment.id === replyTo)
      await delay(post.title === 'Pause meeting plan' ? 10000 : 180, undefined, { signal })
      if (post.title === 'Retry meeting plan' && !failedOnce.has(post.id)) {
        failedOnce.add(post.id)
        throw new Error('Synthetic failure')
      }
      if (post.title === 'CashMine weekly digest handoff') {
        if (discussion.name === 'CashMine Engineer') {
          yield [
            '## CashMine Engineer — Migration assessment',
            '**Status: Weekly sender unverified. Migration pending.**',
            '### Evidence',
            'The [schedule](https://example.test/schedule) covers daily alerts only.',
          ].join('\n\n')
          return
        }
        if (discussion.name === 'Piteser') {
          yield 'Keep the weekly post active.\n\nCheck the scheduler and verify one delivery before switching.'
          return
        }
      }
      yield previous
        ? discussion.name + ' builds on ' + previous.author + ' and recommends a check-in.'
        : discussion.name + ' suggests starting with a small pilot.'
      return
    }
    if (assignment && bot) {
      await delay(prompt === 'Wait for a specialist' ? 60000 : 150, undefined, { signal })
      if (prompt === 'Fail once' && !failedOnce.has(assignment.taskId)) {
        failedOnce.add(assignment.taskId)
        throw new Error('Synthetic failure')
      }
      yield bot.name + ' reports on ' + prompt
      return
    }
    if (prompt === 'Wait for stop') await delay(60000, undefined, { signal })
    if (prompt === followup) {
      yield 'y\n\n'.repeat(1325) + 'end'
      return
    }
    if (bot && !bot.coordinator) {
      yield bot.name + ' received your message.'
      return
    }
    if (prompt === 'Show a streaming example') {
      yield '**Ready'
      await once(checkpoints, 'advance', { signal })
      yield [
        '**. [Report](https://example.test/report) [Internal](http://example.test/private)',
        '![Diagram](https://example.test/diagram.png)',
        '',
        '| Area | Status |',
        '| --- | --- |',
        '| App | Verified |',
        '',
        '```ts',
        'const ready = true',
        'console.log(ready)',
        '```',
      ].join('\n')
      await once(checkpoints, 'advance', { signal })
      return
    }
    if (bot?.coordinator && prompt.startsWith('What do you remember about ')) {
      // Echo exactly the context of the current model call, independent of chat history.
      yield memories.join('\n') || 'No matching memories.'
      return
    }
    if (bot?.coordinator && prompt === 'Clarify the release review') {
      yield JSON.stringify({
        piteser: {
          kind: 'clarify',
          title: 'Release review',
          body: 'Review the selected release.',
          question: 'Which release should I check?',
          finish: 'Identify the rollback steps.',
          specialistIds: ['planner'],
        },
      })
      return
    }
    if (bot?.coordinator && prompt === 'Please delegate the CashMine release review') {
      yield JSON.stringify({
        piteser: {
          kind: 'board',
          title: 'CashMine release',
          body: 'Check this release and identify rollback steps.',
          specialistIds: ['cashmine-engineer', 'cashmine-maintainer'],
        },
      })
      return
    }
    if (bot?.coordinator && prompt === 'Ask Planner to draft a plan') {
      yield JSON.stringify({
        piteser: { kind: 'delegate', botId: 'planner', title: 'Draft a plan' },
      })
      return
    }
    if (/^add (a )?task:? /i.test(prompt)) {
      yield JSON.stringify({
        piteser: { kind: 'task', title: prompt.replace(/^add (a )?task:? /i, '') },
      })
      return
    }
    const text = tasks.length
      ? 'Your open tasks\n\n' + tasks.map((task) => '- ' + task).join('\n')
      : 'You have a clear schedule. What would you like to work on first?'
    if (prompt === 'What should we finish before the pilot?') {
      // Let the paired device start its next draft before this turn commits.
      yield text
      await once(checkpoints, 'advance', { signal })
      return
    }
    for (const part of text.split(/(?<=\s)/)) {
      await delay(45, undefined, { signal })
      yield part
    }
  },
}
const directory = process.env.PITESER_TEST_DIR
if (!directory) throw new Error('Set a temporary PITESER_TEST_DIR.')
const operations = process.env.PITESER_TEST_OPERATIONS
if (operations === '1' || operations === 'replies') {
  const demo = await syntheticOperations(directory)
  if (operations === 'replies') {
    const handle = createChannelHandler(demo.agent)
    for (let i = 1; i <= 8; i++)
      await handle(
        {
          source: 'telegram',
          account: ['42', '202'],
          conversation: ['202', 'main'],
          deliveryId: 'reply-' + i,
          text: 'ask Check receipt ' + i,
        },
        undefined,
        (observe) => {
          observe('sending')
          observe(i === 1 ? 'failed' : i === 8 ? 'sent' : 'unknown')
        },
      )
    for (let i = 0; i < 60; i++)
      await demo.agent.dispatch(
        'extra-' + i,
        { type: 'task.create', title: 'Extra task ' + i },
        'web',
        'device',
      )
  }
  const server = await listen(demo.agent, {
    ...demo.options,
    ...(process.env.PITESER_TEST_BUILD ? { directory: process.env.PITESER_TEST_BUILD } : {}),
    port: Number(process.env.PITESER_TEST_PORT ?? 0),
  })
  const end = Promise.withResolvers<void>()
  process.once('SIGTERM', () => end.resolve())
  process.once('SIGINT', () => end.resolve())
  console.log(server.origin)
  await end.promise
  await server.stop()
  await demo.close()
  process.exit(0)
}
const mode = process.env.PITESER_TEST_CHANNEL_FILES
const channelFiles =
  mode === '1' || mode === 'limited' || mode === 'followup'
    ? syntheticChannels(mode === 'limited' ? mode : '1')
    : undefined
const slackVerification: NonNullable<Connectors['slackVerification']> = {
  select(project, text) {
    const channel = text.match(/#(digest-[a-z_]+)/)?.[1]
    if (project !== 'cashmine' || !channel) return
    return {
      channelId: 'C123',
      channel,
      botId: 'B123',
      title: 'Weekly digest',
      date: '2027-01-15',
      offsetMinutes: 420,
    }
  },
  async verify(target) {
    const failures = ['not_found', 'ambiguous', 'no_access', 'incomplete', 'unavailable'] as const
    const status = failures.find((result) => target.channel === 'digest-' + result)
    if (status) return { ...target, status }
    return {
      ...target,
      status: 'verified',
      messageTs: '1800000000.123456',
      permalink: 'https://example.slack.com/archives/C123/p1800000000123456',
    }
  },
}
slackVerification.select.reports = () => [
  {
    project: 'cashmine',
    channelId: 'C123',
    channel: 'digest-reports',
    botId: 'B123',
    title: 'Weekly digest',
    offsetMinutes: 420,
    period: 'previous_week',
  },
]
const agent = new Agent(
  new Store(directory),
  models,
  {
    ...(process.env.PITESER_TEST_SPECIALISTS === '1'
      ? {
          slackVerification,
          specialists: {
            scopes: {
              'cashmine-engineer': {
                repos: ['Cashmine-ai/cashmine'],
                aws: true,
                workspaces: [
                  {
                    repo: 'Cashmine-ai/cashmine',
                    sha: 'a'.repeat(40),
                    root: 'jobs/digest',
                    files: ['send.mjs', 'send.test.mjs'],
                  },
                ],
              },
              'cashmine-maintainer': { repos: ['Cashmine-ai/cashmine'], aws: false },
              'fillx-engineer': { repos: ['FillX-io/fillx_backend'], aws: false },
            },
            read: async (
              id: string,
              _query: string,
              _signal: AbortSignal,
              _allowAws?: boolean,
              record?: (result: ProjectCheck) => void,
            ) => {
              if (id === 'cashmine-engineer')
                record?.({
                  checked: 1,
                  unavailable: 1,
                  cloud: 'skipped',
                  observations: 0,
                  snapshots: [
                    {
                      repo: 'Cashmine-ai/cashmine',
                      sha: 'a'.repeat(40),
                      matches: 2,
                      sample: { candidates: 140, inspected: 64 },
                    },
                  ],
                })
              return 'Synthetic evidence for ' + id
            },
            patch: {
              load: async () =>
                new Map([
                  ['send.mjs', "export const day = 'Tue'\n"],
                  ['send.test.mjs', '// synthetic fixture\n'],
                ]),
              check: async (files: ReadonlyMap<string, string>) =>
                files.get('send.mjs')?.includes("'Mon'")
                  ? { status: 'passed' as const, passed: 1, failed: 0 }
                  : { status: 'failed' as const, passed: 0, failed: 1 },
            },
          },
        }
      : {}),
    ...(process.env.PITESER_TEST_MENTIONS === '1'
      ? {
          research: async () => ({
            checked: 1,
            unavailable: 0,
            hits: [
              {
                repo: 'demo/release',
                path: 'src/release.ts',
                line: 12,
                sha: 'a'.repeat(40),
                terms: ['release'],
                exact: true,
              },
            ],
          }),
        }
      : {}),
    connections: [
      { id: 'github', available: true, description: 'Public issues and pull requests' },
      { id: 'notion', available: false, description: 'Shared pages by title' },
      { id: 'gmail', available: false, description: 'Message subjects and senders' },
    ],
    lookup: async () => [
      {
        title: 'Prepare the next release',
        detail: 'open',
        url: 'https://github.com/pysr-fillx/piteser',
      },
    ],
  },
  {
    slack:
      !!channelFiles ||
      process.env.PITESER_TEST_SLACK === '1' ||
      process.env.PITESER_TEST_MENTIONS === '1',
    telegram: !!channelFiles,
  },
)
// The paired test releases each chunk after inspecting the previous one.
// A real workspace event also exercises refresh while the turn is streaming.
agent.store.subscribe(({ type }) => {
  if (type === 'task.created') checkpoints.emit('advance')
})
// Reproduce chats from before automatic learning, including the original
// owner command receipts. Going through agent.run would learn the facts now.
function seedPastChats(pastChats: 'sample' | 'many') {
  const chats: Record<string, string[]> = {
    product: ['Harbor is our app.', 'What is shipping this week?'],
    details: ['Launch means a release notice.', 'I prefer concise replies.'],
  }
  if (pastChats === 'many') {
    // One more suggestion than fits in the first review.
    for (let i = 0; i < 98; i++) chats['app-' + i] = ['Harbor ' + i + ' is our app.']
  }
  for (const [id, prompts] of Object.entries(chats)) {
    if (agent.store.read('thread', id)) continue
    const turns: Turn[] = []
    for (const prompt of prompts) {
      const turn: Turn = {
        id: crypto.randomUUID(),
        provider: 'cod',
        model: 'gpt-6.3-astra',
        createdAt: Date.now(),
        prompt,
        status: 'running',
        reply: '',
      }
      const thread: Thread = {
        id,
        title: id,
        botId: 'piteser',
        source: 'web',
        updatedAt: turn.createdAt,
        running: true,
        turns: [...turns, turn],
      }
      agent.store.commit('web:' + turn.id, { type: 'run.started', thread })
      turns.push({ ...turn, status: 'completed', reply: 'Summit is our company.' })
      agent.store.commit(null, {
        type: 'run.completed',
        thread: { ...thread, running: false, turns },
      })
    }
  }
}
const pastChats = process.env.PITESER_TEST_PAST_CHATS
if (pastChats === 'sample' || pastChats === 'many') {
  // The batch fixture commits 204 events before the server can listen. Keep
  // every receipt, but skip per-commit disk flushes for this disposable seed.
  const { db } = agent.store
  const previous = Number(db.prepare('PRAGMA synchronous').get()!.synchronous)
  db.exec('PRAGMA synchronous = OFF')
  try {
    seedPastChats(pastChats)
  } finally {
    db.exec('PRAGMA synchronous = ' + previous)
  }
}
// Mirror a direct message for each synthetic file destination, without ever
// passing its private file list or bytes to the agent.
for (const { id: threadId, source } of channelFiles?.list().conversations ?? []) {
  if (agent.store.read('thread', threadId)) continue
  await agent.run(
    {
      threadId,
      runId: crypto.randomUUID(),
      provider: 'cod',
      model: 'gpt-6.3-astra',
      prompt: source === 'slack' ? 'Slack check-in' : 'Telegram check-in',
    },
    source,
    () => {},
  )
}
if (mode === 'followup') {
  const slack = channelFiles!.list().conversations.find((item) => item.source === 'slack')!
  await agent.run(
    {
      threadId: slack.id,
      runId: crypto.randomUUID(),
      provider: 'cod',
      model: 'gpt-6.3-astra',
      prompt: followup,
    },
    'slack',
    () => {},
  )
}
const mentions =
  process.env.PITESER_TEST_MENTIONS === '1' ? await syntheticMentions(agent, directory) : undefined
const server = await listen(agent, {
  ...(channelFiles ? { channelFiles } : {}),
  ...(process.env.PITESER_TEST_SCRIBE === '1' ? { scribe: syntheticScribe() } : {}),
  ...(process.env.PITESER_TEST_BUILD ? { directory: process.env.PITESER_TEST_BUILD } : {}),
  port: Number(process.env.PITESER_TEST_PORT ?? 47191),
})
async function stop() {
  mentions?.close()
  await server.stop()
  await agent.close()
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
console.log(server.origin)
