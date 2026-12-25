// A separate executable with no production flag or real accounts. Exercise the
// production HTTP, AG-UI, SQLite and PWA paths through controlled boundaries.
import { setTimeout as delay } from 'node:timers/promises'
import { Agent, Store, type Models } from '@piteser/agent'
import { attachmentTypes, type Thread, type Turn } from '@piteser/core'
import { listen } from '../apps/bot/src/http/web.ts'
import { syntheticScribe } from './telegram-fixture.ts'
import { syntheticChannels } from './channel-files-fixture.ts'

const failedOnce = new Set<string>()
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
  async *generate({ prompt, tasks, discussion, assignment, bot, attachments, memories }, signal) {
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
    if (bot && !bot.coordinator) {
      yield bot.name + ' received your message.'
      return
    }
    if (bot?.coordinator && prompt.startsWith('What do you remember about ')) {
      // Echo exactly the context of the current model call, independent of chat history.
      yield memories.join('\n') || 'No matching memories.'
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
    for (const part of text.split(/(?<=\s)/)) {
      await delay(45, undefined, { signal })
      yield part
    }
  },
}
const directory = process.env.PITESER_TEST_DIR
if (!directory) throw new Error('Set a temporary PITESER_TEST_DIR.')
const mode = process.env.PITESER_TEST_CHANNEL_FILES
const channelFiles = mode === '1' || mode === 'limited' ? syntheticChannels(mode) : undefined
const agent = new Agent(
  new Store(directory),
  models,
  {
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
  { slack: !!channelFiles || process.env.PITESER_TEST_SLACK === '1', telegram: !!channelFiles },
)
// Reproduce chats from before automatic learning, including the original
// owner command receipts. Going through agent.run would learn the facts now.
const pastChats = process.env.PITESER_TEST_PAST_CHATS
if (pastChats === 'sample' || pastChats === 'many') {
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
const server = await listen(agent, {
  ...(channelFiles ? { channelFiles } : {}),
  ...(process.env.PITESER_TEST_SCRIBE === '1' ? { scribe: syntheticScribe() } : {}),
  ...(process.env.PITESER_TEST_BUILD ? { directory: process.env.PITESER_TEST_BUILD } : {}),
  port: Number(process.env.PITESER_TEST_PORT ?? 47191),
})
async function stop() {
  await server.stop()
  await agent.close()
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
console.log(server.origin)
