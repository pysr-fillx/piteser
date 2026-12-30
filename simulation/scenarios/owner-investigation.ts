import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { WebSocketServer } from 'ws'
import { ToolAudit } from '@piteser/core/audit'
import { auth, env, mention, message } from '../../demo/fixture.ts'
import { scenario } from '../harness.ts'

const settings = {
  ...env,
  PITESER_SLACK_TOOLS: 'on',
  PITESER_TOOLS: 'on',
  PITESER_SLACK_REPLIES: 'on',
  PITESER_SLACK_AGENT_URL: 'https://legacy.example/chat',
  PITESER_SLACK_AGENT_MODEL: 'plain',
  PITESER_SLACK_AGENT_API_KEY: 'legacy-key',
  PITESER_AGENT_URL: 'https://private.example/chat',
  PITESER_AGENT_MODEL: 'investigator',
  PITESER_AGENT_API_KEY: 'investigation-key',
}

// Preload only in the isolated CLI process. Slack uses a loopback socket and
// every HTTP request terminates here, including model tool-call round trips.
if (import.meta.url.endsWith('?offline')) {
  const providers: string[] = []
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input).href
    if (url === 'https://slack.com/api/auth.test')
      return Response.json(auth, {
        headers: { 'x-oauth-scopes': 'app_mentions:read,im:history,chat:write' },
      })
    if (url === 'https://slack.com/api/apps.connections.open')
      return Response.json({ ok: true, url: process.env.MOCK_SOCKET })
    assert.ok(typeof init?.body === 'string')
    const text = init.body
    if (url.startsWith('https://slack.com/api/chat.')) {
      const { channel, text: answer } = Object.fromEntries(new URLSearchParams(text))
      if (url.endsWith('chat.update'))
        process.send?.({ channel, answer: answer?.split('\n')[0], providers: providers.splice(0) })
      return Response.json({ ok: true, channel, ts: '1800000000.000001' })
    }
    const body = JSON.parse(text)
    const authorization = new Headers(init?.headers).get('authorization')
    assert.doesNotMatch(text, /xoxb-|xapp-|private-file|legacy-key|investigation-key/)
    if (url === settings.PITESER_SLACK_AGENT_URL) {
      providers.push('legacy')
      assert.equal(authorization, 'Bearer legacy-key')
      assert.equal(body.messages[1].content, 'ping')
      assert.equal(body.tools, undefined)
      return Response.json({ choices: [{ message: { content: 'plain reply' } }] })
    }
    providers.push('private')
    assert.equal(url, settings.PITESER_AGENT_URL)
    assert.equal(authorization, 'Bearer investigation-key')
    assert.equal(body.model, 'investigator')
    if (body.messages[1].content === 'provider down') return new Response('', { status: 503 })
    if (body.messages.length === 2)
      return Response.json({
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              tool_calls: [
                {
                  type: 'function',
                  id: 'thread',
                  function: { name: 'slack_read_thread', arguments: '{}' },
                },
              ],
            },
          },
        ],
      })
    const result = JSON.parse(body.messages.at(-1).content)
    assert.equal(result.value.messages[0].text, 'my private question')
    return Response.json({
      choices: [
        { finish_reason: 'stop', message: { role: 'assistant', content: 'private reply' } },
      ],
    })
  }
}

export default scenario('owner-investigation', async (sim) => {
  const config = { ...settings, PITESER_DATA_DIR: sim.directory }
  const args = ['--import', import.meta.url + '?offline', 'src/main.js']
  const doctor = (overrides: NodeJS.ProcessEnv = {}) =>
    spawnSync(process.execPath, [...args, '--doctor'], {
      env: { ...config, ...overrides },
      encoding: 'utf8',
      timeout: 6000,
    })
  const grant = (members: string[]) =>
    writeFile(
      join(sim.directory, 'tools.json'),
      JSON.stringify({
        slack: {
          accountId: 'TTEST:ATEST',
          channelId: 'DDM',
          threadId: '1731000000.001000',
          read: { private: members },
        },
      }),
    )
  await grant(['owner', 'investigator'])
  const preflight = doctor()
  assert.equal(preflight.status, 0)
  assert.match(preflight.stdout, /Private Slack owner tools configured/)
  for (const missing of ['PITESER_SLACK_REPLIES', 'PITESER_TOOLS', 'PITESER_AGENT_MODEL'])
    assert.equal(doctor({ [missing]: '' }).status, 1)
  assert.match(doctor({ SLACK_APP_ID: 'AOTHER' }).stderr, /different installation/)
  assert.match(doctor({ PITESER_SLACK_TOOLS: 'yes' }).stderr, /Set PITESER_SLACK_TOOLS/)
  sim.step('checked local configuration')

  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const signal = AbortSignal.timeout(10_000)
  server.on('connection', (socket) =>
    socket.send(JSON.stringify({ type: 'hello', connection_info: { app_id: env.SLACK_APP_ID } })),
  )
  const worker = spawn(process.execPath, args, {
    env: { ...config, MOCK_SOCKET: 'ws://127.0.0.1:' + address.port },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
  try {
    assert.deepEqual((await once(worker, 'message', { signal }))[0], { type: 'ready' })
    const socket = server.clients.values().next().value!
    async function send(payload: unknown, reply: boolean) {
      const response = reply ? once(worker, 'message', { signal }) : undefined
      const ack = once(socket, 'message', { signal })
      socket.send(JSON.stringify({ type: 'events_api', envelope_id: 'sample', payload }))
      await ack
      if (response) {
        const [result] = await response
        sim.step('updated reply', result)
        return result
      }
    }
    const dm = message({ text: 'my private question' })
    assert.deepEqual(await send(dm, true), {
      channel: 'DDM',
      answer: 'private reply',
      providers: ['private', 'private'],
    })
    await send(dm, false)
    await send(message({ user: 'UOTHER' }, { event_id: 'other' }), false)
    await send(message({ bot_id: 'BOTHER' }, { event_id: 'bot' }), false)
    await send(message({}, { event_id: 'foreign', team_id: 'TOTHER' }), false)
    await send(
      message({}, { event_id: 'other-bot', authorizations: [{ is_bot: true, user_id: 'UOTHER' }] }),
      false,
    )
    assert.deepEqual(await send(mention, true), {
      channel: 'CTEST',
      answer: 'plain reply',
      providers: ['legacy'],
    })
    const failed = message({ text: 'provider down' }, { event_id: 'provider' })
    assert.deepEqual(await send(failed, true), {
      channel: 'DDM',
      answer: 'I couldn’t finish this reply. Please try again.',
      providers: ['private'],
    })
    await grant(['owner'])
    assert.deepEqual(await send(message({ text: 'revoked' }, { event_id: 'revoked' }), true), {
      channel: 'DDM',
      answer: 'I couldn’t finish this reply. Please try again.',
      providers: [],
    })
    const audit = new ToolAudit(sim.directory)
    try {
      assert.deepEqual(
        audit.recent().map(({ tool, actorId, audience }) => [tool, actorId, audience]),
        [['slack_read_thread', 'owner', 'private']],
      )
    } finally {
      audit.close()
    }
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) {
      const exited = once(worker, 'exit')
      worker.kill('SIGKILL')
      await exited
    }
    for (const socket of server.clients) socket.terminate()
    server.close()
  }
})
