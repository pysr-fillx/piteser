// Run after the production PWA build. A separate CLI process pairs the
// browser with the listener using only an isolated data directory.
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { on, once } from 'node:events'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WebSocketServer } from 'ws'
import type { Workspace } from '@piteser/core'
import { domainPath, domains } from '@piteser/core/operations'
import { workResult } from '@piteser/core/operations/work'
import type { ChannelFiles } from '../apps/bot/src/channels/files.ts'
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
  'Slack, Telegram, chat and the paired console share one production agent',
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
    const cod = join(home, 'fixture-cod')
    await writeFile(
      cod,
      `#!/usr/bin/env node
const fs = require('node:fs')
const input = fs.readFileSync(0, 'utf8')
fs.appendFileSync(process.env.HOME + '/model-calls', 'call\\n')
if (!input.includes('specialist reporting back to Piteser') ||
    !input.includes('Planner') || !input.includes('Plan the picnic') ||
    input.includes('Collect parcel')) process.exit(1)
console.log('Bring fruit and a picnic blanket.')
`,
      { mode: 0o700 },
    )
    const origin = 'http://127.0.0.1:' + port
    const web = (path: string, init?: RequestInit) =>
      fetch(origin + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(4000) })
    const isolated = {
      ...env,
      HOME: home,
      PITESER_DATA_DIR: join(home, 'data'),
      PITESER_WEB_PORT: String(port),
      PITESER_COD_BIN: cod,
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
    // The release installs production dependencies after building both UIs.
    // A successful chat build alone does not guarantee the console shipped.
    const assets = new Set<string>()
    let consoleHtml: string | undefined
    for (const domain of domains) {
      const shell = await web(domainPath(domain))
      assert.equal(shell.status, 200)
      assert.equal(shell.headers.get('cache-control'), 'no-store')
      const html = await shell.text()
      consoleHtml ??= html
      assert.equal(html, consoleHtml, 'Every console deep link must return the same shell')
      assert.match(html, /<script[^>]+src="\/console\/assets\/[\w.-]+\.js"/)
      assert.match(html, /href="\/console\/assets\/[\w.-]+\.css"/)
      for (const match of html.matchAll(/(?:src|href)="(\/console\/assets\/[\w.-]+)"/g))
        assets.add(match[1]!)
    }
    // Lazy routes do not appear as script tags in the entry document.
    for (const file of await readdir(new URL('../apps/web/dist/console/assets/', import.meta.url)))
      assets.add('/console/assets/' + file)
    for (const path of assets) {
      const asset = await web(path)
      assert.equal(asset.status, 200, path)
      assert.match(asset.headers.get('cache-control') ?? '', /immutable/)
      assert.ok((await asset.arrayBuffer()).byteLength > 0, path)
    }
    const readWork = (cookie = '') =>
      web('/api/operations/work', {
        method: 'POST',
        headers: { origin, cookie, 'content-type': 'application/json' },
        body: '{}',
      })
    assert.equal((await readWork()).status, 401)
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
    assert.deepEqual(
      state.providers.filter((p) => p.available).map((p) => p.id),
      ['cod'],
    )
    assert.equal(state.bots.find((b) => b.coordinator)?.name, 'Piteser')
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
      text: '○ ' + state.tasks[0]!.id.slice(0, 8) + ' Collect parcel · Piteser · open',
    })

    const delivery = message(
      { text: 'delegate Planner Plan the picnic', thread_ts: '1740000000.000123' },
      { event_id: 'Ev-delegate' },
    )
    const deliver = (id: string) =>
      socket.send(JSON.stringify({ type: 'events_api', envelope_id: id, payload: delivery }))
    const replies: unknown[] = []
    child.on('message', (value: unknown) => {
      if (value && typeof value === 'object' && 'type' in value && value.type === 'slack-reply')
        replies.push(value)
    })
    const completed = report(child, 'slack-reply')
    deliver('delegate')
    deliver('duplicate-while-running')
    const sent = await completed
    const after = (await (await web('/api/state', { headers: { cookie } })).json()) as Workspace
    assert.equal(after.tasks.length, 2)
    const picnic = after.tasks.find((task) => task.title === 'Plan the picnic')!
    assert.equal(picnic.botId, 'planner')
    assert.equal(picnic.work?.bot.name, 'Planner')
    assert.equal(picnic.work?.status, 'completed')
    assert.equal(picnic.work?.report, 'Bring fruit and a picnic blanket.')
    const dashboard = await readWork(cookie)
    assert.equal(dashboard.status, 200)
    const { items } = workResult.parse(await dashboard.json())
    assert.equal(items.find((row) => row.id === state.tasks[0]!.id)?.source, 'telegram')
    const delegated = items.find((row) => row.id === picnic.id)
    assert.equal(delegated?.source, 'slack')
    assert.equal(delegated.intake?.kind, 'command')
    assert.ok(delegated.agents.some((agent) => agent.id === 'planner'))
    assert.deepEqual(sent, {
      type: 'slack-reply',
      channel: delivery.event.channel,
      thread: delivery.event.thread_ts,
      text: 'Piteser · Planner · ' + picnic.id.slice(0, 8) + '\n' + picnic.work.report,
    })
    // A fresh event fences the replay, so we can check both responses without
    // sleeping or assuming how long a duplicate takes to reach the router.
    deliver('duplicate-after-report')
    const check = report(child, 'slack-reply')
    socket.send(
      JSON.stringify({
        type: 'events_api',
        envelope_id: 'ping',
        payload: message({}, { event_id: 'Ev-ping' }),
      }),
    )
    assert.deepEqual(await check, {
      type: 'slack-reply',
      channel: dm.event.channel,
      thread: dm.event.ts,
      text: 'Pong! Slack is connected.',
    })
    assert.equal(replies.length, 2)
    assert.equal(await readFile(join(home, 'model-calls'), 'utf8'), 'call\n')

    // Ordinary owner messages create destinations even before a file is sent.
    // This fixture uses only the original three Slack scopes.
    const inbox = await web('/api/channel-files', { headers: { cookie } })
    assert.equal(inbox.status, 200)
    const list = (await inbox.json()) as ReturnType<ChannelFiles['list']>
    assert.deepEqual(list.capabilities, {
      slack: { enabled: true, read: false, send: false },
      telegram: { enabled: true, read: true, send: true },
    })
    assert.deepEqual(list.conversations.map((room) => room.thread).sort(), [
      'DDM · thread ' + dm.event.ts,
      'DDM · thread ' + delivery.event.thread_ts,
      'Direct chat',
    ])
    assert.ok(list.conversations.every((room) => !room.files.length))
    assert.doesNotMatch(JSON.stringify(list), /Collect parcel|Plan the picnic|fixture/)

    const stopped = Promise.all([
      once(child, 'exit', { signal: AbortSignal.timeout(4000) }),
      report(child, 'poll-stopped'),
    ])
    child.kill('SIGTERM')
    const [exit] = await stopped
    assert.deepEqual(exit, [0, null])
  },
)
