// Run after the production PWA build. A separate CLI process pairs the
// browser with the listener using only an isolated data directory.
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { on, once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WebSocketServer } from 'ws'
import type { Workspace } from '@piteser/core'
import { env, message, settings } from '../demo/fixture.ts'
import { ready } from '../ops/service.mts'

async function availablePort() {
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const address = listener.address()
  assert.ok(address && typeof address === 'object')
  const closed = once(listener, 'close')
  listener.close()
  await closed
  return address.port
}

async function report(child: ChildProcess, type: string) {
  for await (const [raw] of on(child, 'message', {
    close: ['exit'],
    signal: AbortSignal.timeout(8000),
  })) {
    const message: unknown = raw
    if (message && typeof message === 'object' && 'type' in message && message.type === type)
      return message
  }
  throw new Error('CLI exited before ' + type)
}

await test(
  'Slack, Telegram and the paired PWA share one production agent',
  { timeout: 18000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'piteser-combined-'))
    const slack = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await once(slack, 'listening')
    const address = slack.address()
    assert.ok(address && typeof address === 'object')
    slack.on('connection', (socket) => {
      socket.send(JSON.stringify({ type: 'hello', connection_info: { app_id: settings.appId } }))
    })

    const port = await availablePort()
    const origin = 'http://127.0.0.1:' + port
    const web = (path: string, init?: RequestInit) =>
      fetch(origin + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(4000) })
    const isolated = {
      ...env,
      HOME: home,
      PITESER_DATA_DIR: join(home, 'data'),
      PITESER_WEB_PORT: String(port),
      PITESER_COD_BIN: join(home, 'missing-cod'),
      PITESER_CLAUDE_BIN: join(home, 'missing-claude'),
      PITESER_POOL_KEY_FILE: join(home, 'missing-key'),
      MOCK_SLACK_PORT: String(address.port),
      TELEGRAM_BOT_TOKEN: '12345:fixture',
      TELEGRAM_OWNER_ID: '601',
    }
    const cli = ['--import', './e2e/combined-mock.ts', 'src/main.js']
    const child = spawn(process.execPath, cli, {
      env: isolated,
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    })
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      for (const client of slack.clients) client.terminate()
      slack.close()
      await rm(home, { recursive: true, force: true })
    })
    const [, telegram] = await Promise.all([
      ready(child, 8000, 25),
      report(child, 'telegram-reply'),
    ])
    assert.deepEqual(telegram, {
      type: 'telegram-reply',
      body: {
        chat_id: 601,
        reply_parameters: { message_id: 7 },
        link_preview_options: { is_disabled: true },
        text: 'Added task “Collect parcel”.',
      },
    })
    assert.equal(slack.clients.size, 1)

    const page = await web('/')
    const script = /<script[^>]+src="(\/assets\/[\w.-]+\.js)"/.exec(await page.text())?.[1]
    assert.ok(script, 'Expected the compiled PWA entry point')
    const bundle = await web(script)
    assert.equal(bundle.status, 200)
    assert.match(bundle.headers.get('content-type') ?? '', /javascript/)
    assert.ok((await bundle.text()).length > 0)
    const code = execFileSync(process.execPath, [...cli, '--pair'], {
      env: isolated,
      encoding: 'utf8',
      timeout: 5000,
    })
      .trim()
      .split('\n')
      .at(-1)
    const paired = await web('/api/session', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    })
    assert.equal(paired.status, 200)
    const cookie = paired.headers.get('set-cookie')?.split(';')[0]
    assert.ok(cookie)
    const response = await web('/api/state', { headers: { cookie } })
    assert.equal(response.status, 200)
    const state = (await response.json()) as Workspace
    assert.equal(state.telegram, true)
    assert.equal(state.slack, true)
    assert.ok(state.providers.every((p) => !p.available))
    assert.deepEqual(
      state.tasks.map((task) => task.title),
      ['Collect parcel'],
    )

    const reply = report(child, 'slack-reply')
    const dm = message({ text: 'tasks' })
    const [socket] = slack.clients
    assert.ok(socket)
    socket.send(JSON.stringify({ type: 'events_api', envelope_id: 'list-tasks', payload: dm }))
    assert.deepEqual(await reply, {
      type: 'slack-reply',
      channel: dm.event.channel,
      thread: dm.event.ts,
      text: '○ ' + state.tasks[0]!.id.slice(0, 8) + ' Collect parcel',
    })

    const stopped = Promise.all([
      once(child, 'exit', { signal: AbortSignal.timeout(4000) }),
      report(child, 'poll-stopped'),
    ])
    child.kill('SIGTERM')
    const [exit] = await stopped
    assert.deepEqual(exit, [0, null])
  },
)
