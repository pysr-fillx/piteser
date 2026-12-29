import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import type { Agent } from '@piteser/agent'
import type { SlackMention } from '@piteser/core'
import type { Fixture } from './fixture.ts'

type Input = Pick<SlackMention, 'text'> &
  Partial<
    Pick<
      SlackMention,
      | 'sender'
      | 'senderId'
      | 'channelId'
      | 'threadTs'
      | 'reviewOnly'
      | 'researchOnly'
      | 'observed'
      | 'recovered'
      | 'followupContext'
    >
  >

// Only the standalone test server imports this. Run the control on its own
// loopback port so the production HTTP handler has no test routes.
export async function syntheticMentions(agent: Agent, directory: string) {
  const identity = { teamId: 'TDEMO', appId: 'ADEMO' }
  const directoryLabels = new Map([
    ['UJULES', 'Jules'],
    ['WLEE', 'Lee'],
    ['UMINA', 'Mina'],
    ['UDOM', 'Dom'],
    ['UMAIL', 'Mika Chen'],
    ['UOWNER', 'Owner'],
    ['CTEAM', 'cashmine-team-ai'],
  ])
  agent.slackInbox.bind(
    {
      ...identity,
      ownerId: 'UOWNER',
      confirmDirect: async () => true,
      async lookupLabel(id) {
        return directoryLabels.get(id)
      },
      async send(_channel, _thread, text) {
        return text === 'Uncertain delivery'
          ? 'unknown'
          : text === 'Reject delivery'
            ? 'failed'
            : 'sent'
      },
    },
    process.env.PITESER_TEST_AUTO_BOARD === '1',
    process.env.PITESER_TEST_DECISIONS === '1',
  )
  if (process.env.PITESER_TEST_MONITORING === '1')
    agent.attachSlackHistory(
      { ...identity, ownerId: 'UOWNER' },
      {
        channels: async () => [{ id: 'CTEAM', name: 'cashmine-team-ai' }],
        scan: async () => [],
        replay: async () => undefined,
      },
    )
  function inject(
    {
      text,
      sender = 'human',
      senderId,
      channelId = 'CRELEASE',
      threadTs,
      reviewOnly,
      researchOnly,
      observed,
      recovered,
      followupContext,
    }: Input,
    sequence: number,
  ) {
    // Stable seed across restarts, then fresh posts after any grants.
    const seconds = sequence === 1 ? 1780000000 : Math.ceil(Date.now() / 1000) + 1
    const messageTs = seconds + '.' + String(sequence).padStart(6, '0')
    return agent.slackInbox.receive({
      ...identity,
      channelId,
      ...(channelId === 'CRELEASE' ? { channelLabel: 'release' } : {}),
      eventId: 'Ev' + sequence,
      messageTs,
      threadTs: threadTs ?? messageTs,
      sender,
      senderId: senderId ?? (sender === 'bot' ? 'BATLAS' : sender === 'owner' ? 'UOWNER' : 'UMAYA'),
      senderLabel: sender === 'bot' ? 'Atlas' : sender === 'human' ? 'Maya' : 'Owner',
      reviewOnly,
      researchOnly,
      observed,
      recovered,
      followupContext,
      text,
    })
  }
  await inject({ text: 'Can we ship the release today?' }, 1)
  const server = createServer(async (req, res) => {
    if (
      req.method !== 'POST' ||
      req.url !== '/__test/mention' ||
      req.headers['content-type'] !== 'application/json'
    ) {
      res.writeHead(404).end()
      return
    }
    try {
      let data = ''
      for await (const chunk of req) data += chunk
      await inject(JSON.parse(data), agent.store.revision + 1)
      res.writeHead(204).end()
    } catch {
      res.writeHead(400).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No mention fixture address')
  await writeFile(
    join(directory, 'mention-url'),
    'http://127.0.0.1:' + address.port + '/__test/mention',
  )
  return server
}

export async function emitMention(app: Fixture, input: Input): Promise<void> {
  const url = await readFile(join(app.build, '..', 'mention-url'), 'utf8')
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (response.status !== 204) throw new Error('Mention fixture rejected input')
}
