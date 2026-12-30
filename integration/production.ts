import { execFileSync, spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { ready, stop } from '../ops/service.mts'

const env = { TELEGRAM_BOT_TOKEN: '8:fixture', TELEGRAM_OWNER_ID: '7' }
const args = ['--import', './demo/mock-channels.ts', 'src/main.js']

test('a Telegram-only deployment can check its bot without starting polling', () => {
  const output = execFileSync(process.execPath, [...args, '--doctor'], {
    env,
    encoding: 'utf8',
    timeout: 6000,
  })
  assert.match(output, /Telegram bot verified through getMe/)
})

test('the installed CLI persists owner events once across restarts and leaves the old database alone', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-cli-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const legacy = join(directory, 'piteser.sqlite')
  const file = join(directory, 'events.sqlite')
  await writeFile(legacy, 'untouched')
  for (let run = 0; run < 2; run++) {
    const worker = spawn(process.execPath, args, {
      env: {
        ...env,
        PITESER_DATA_DIR: directory,
        // Legacy settings must not start a web server, model, or publisher.
        PITESER_WEB_PORT: 'invalid',
        PITESER_SLACK_AUTO_BOARD: '1',
        PITESER_X_ANNOUNCEMENTS: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    const calls: unknown[] = []
    let output = ''
    worker.stdout!.on('data', (data) => {
      output += data
    })
    worker.stderr!.on('data', (data) => {
      output += data
    })
    const polled = Promise.withResolvers<void>()
    worker.on('message', (data: { type: string }) => {
      if (data.type !== 'ready') calls.push(data)
      if (data.type === 'polled') polled.resolve()
    })
    worker.once('exit', () => polled.reject(new Error('Listener stopped before completing a poll')))
    try {
      const timeout = setTimeout(() => polled.reject(new Error('Missing Telegram poll')), 6000)
      t.after(() => clearTimeout(timeout))
      await Promise.all([ready(worker, 6000, 25), polled.promise])
      const db = new DatabaseSync(file, { readOnly: true })
      try {
        const events = db.prepare('SELECT * FROM events ORDER BY seq').all()
        assert.equal(events.length, 2)
        const [first, second] = events
        assert.equal(first?.source, 'telegram')
        assert.equal(first?.account_id, '8')
        assert.equal(first?.sender_id, '7')
        assert.equal(first?.channel_id, '7')
        assert.equal(first?.message_id, '123')
        assert.equal(first?.thread_id, '42')
        assert.equal(first?.occurred_at, 1731000000000)
        assert.equal(first?.text, 'ask this must be stored only')
        assert.equal(second?.text, 'owner photo')
        assert.deepEqual(JSON.parse(String(second?.attachments)), [
          { ref: 'large', name: 'photo.jpg', type: 'image/jpeg', size: 700 },
        ])
      } finally {
        db.close()
      }
    } finally {
      await stop(worker)
    }
    assert.equal(worker.exitCode, 0)
    assert.deepEqual(calls, [{ type: 'polled', offset: 15 }])
    assert.doesNotMatch(output, /ask this|owner photo|8:fixture/)
    assert.match(
      output,
      run === 0
        ? /telegram .*stored: 2, duplicate: 0, ignored: 3, invalid: 0/
        : /telegram .*stored: 0, duplicate: 2, ignored: 3, invalid: 0/,
    )
  }
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.equal(await readFile(legacy, 'utf8'), 'untouched')
})
