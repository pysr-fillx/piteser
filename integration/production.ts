import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { ready, stop } from '../ops/service.mts'

const env = { TELEGRAM_BOT_TOKEN: '8:fixture', TELEGRAM_OWNER_ID: '7' }
const args = ['--import', './demo/mock-channels.ts', 'src/main.js']

test('a Notion-only listener verifies metadata and saves a page without logging content', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-notion-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'events.sqlite')
  const settings = {
    PITESER_NOTION_TOKEN: 'ntn_never-export',
    PITESER_NOTION_PAGES: '1645235d93f14d5bb056ad6d04926e3f',
    PITESER_DATA_DIR: directory,
  }
  const check = execFileSync(process.execPath, [...args, '--doctor'], {
    env: settings,
    encoding: 'utf8',
    timeout: 6000,
  })
  assert.match(check, /Notion connection verified/)
  assert.doesNotMatch(check, /never-export|private plan/)
  await assert.rejects(stat(file), { code: 'ENOENT' })
  const worker = spawn(process.execPath, args, {
    env: settings,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  let output = ''
  for (const stream of [worker.stdout!, worker.stderr!])
    stream.on('data', (chunk) => {
      output += chunk
    })
  try {
    await ready(worker, 6000, 25)
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const event = db.prepare("SELECT text FROM events WHERE source='notion'")
      for (let i = 0; i < 200 && !event.get(); i++) await delay(25)
      assert.equal(event.get()?.text, 'private plan')
    } finally {
      db.close()
    }
  } finally {
    await stop(worker)
  }
  assert.equal(worker.exitCode, 0)
  assert.match(output, /notion .*stored: 1/)
  assert.doesNotMatch(output, /never-export|private plan|failed/)
})

test('a GitHub-only listener verifies access and stores one issue across restarts', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-github-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const filename = join(directory, 'gh')
  const marker = join(directory, 'last-request')
  const script = `#!/usr/bin/env node
const args = process.argv.slice(2)
const endpoint = args.at(-1).split('?')[0]
if (args[0] !== 'api' || args[args.indexOf('--method') + 1] !== 'GET' ||
  process.env.GH_TOKEN || process.env.GITHUB_TOKEN || process.env.SLACK_BOT_TOKEN || process.env.PITESER_DATA_DIR ||
  process.env.HOME !== ${JSON.stringify(directory)} || process.env.GH_PROMPT_DISABLED !== '1') process.exit(1)
let body = []
if (endpoint === '/repos/team/site') body = { id:88, full_name:'team/site', default_branch:'main' }
if (endpoint.endsWith('/issues')) body = [{ id:1, number:1, title:'private issue', labels:[], assignees:[], state:'open',
  created_at:'2026-12-28T12:00:00Z', updated_at:'2026-12-28T12:00:00Z', user:{login:'someone'} }]
if (endpoint.endsWith('/actions/runs')) body = {workflow_runs:[]}
if (endpoint.endsWith('/releases')) require('node:fs').writeFileSync(${JSON.stringify(marker)},'done')
process.stdout.write('HTTP/2.0 200 OK\\nContent-Type: application/json\\n\\n' + JSON.stringify(body))
`
  await writeFile(filename, script, { mode: 0o700 })
  const settings = {
    PITESER_DATA_DIR: directory,
    HOME: tmpdir(),
    PITESER_CLI_HOME: directory,
    PITESER_CLI_PATH: [directory, dirname(process.execPath)].join(delimiter),
    GH_TOKEN: 'never-export',
    GITHUB_TOKEN: 'never-export',
    PITESER_GITHUB_REPOSITORIES: ' Team/Site,team/site ',
  }
  const check = execFileSync(process.execPath, [...args, '--doctor'], {
    env: settings,
    encoding: 'utf8',
    timeout: 6000,
  })
  assert.match(check, /GitHub CLI verified/)
  await assert.rejects(stat(marker), { code: 'ENOENT' })
  assert.doesNotMatch(check, /never-export|private issue/)
  for (let pass = 0; pass < 2; pass++) {
    const worker = spawn(process.execPath, args, {
      env: settings,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    let output = ''
    worker.stdout!.on('data', (chunk) => {
      output += chunk
    })
    worker.stderr!.on('data', (chunk) => {
      output += chunk
    })
    try {
      await ready(worker, 6000, 25)
      for (let i = 0; i < 200; i++) {
        if (await stat(marker).catch(() => undefined)) break
        await delay(25)
      }
      assert.equal(await readFile(marker, 'utf8'), 'done')
      await rm(marker)
    } finally {
      await stop(worker)
    }
    assert.equal(worker.exitCode, 0)
    assert.doesNotMatch(output, /never-export|private issue|failed/)
    assert.match(
      output,
      pass ? /github .*stored: 0, duplicate: 1/ : /github .*stored: 1, duplicate: 0/,
    )
  }
})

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

test('AWS-only doctor checks named and discovered profiles without credential overrides or polling', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-aws-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const filename = join(directory, 'aws')
  const marker = join(directory, 'calls')
  await writeFile(
    filename,
    `#!/usr/bin/env node
const args = process.argv.slice(2)
const action = args.slice(0,2).join(' ')
require('node:fs').appendFileSync(${JSON.stringify(marker)},action+'\\n')
if (process.env.HOME !== ${JSON.stringify(directory)} || process.env.AWS_EC2_METADATA_DISABLED !== 'true' ||
    process.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS !== 'true' || process.env.AWS_SECRET_ACCESS_KEY || process.env.AWS_ACCESS_KEY_ID || process.env.AWS_SESSION_TOKEN ||
    process.env.GH_TOKEN || process.env.SLACK_BOT_TOKEN || !args.includes('--no-cli-pager') ||
    !args.includes('--no-cli-auto-prompt')) process.exit(1)
if (action === 'configure list-profiles') console.log('expired\\ndemo')
else if (args[args.indexOf('--profile')+1] !== 'demo') {
  console.error('never-export')
  process.exit(1)
}
else if (action === 'sts get-caller-identity') console.log('"123456789012"')
else if (action === 'ec2 describe-regions') console.log('["us-east-1","eu-west-1"]')
else process.exit(1)
`,
    { mode: 0o700 },
  )
  for (const targets of ['demo@*', '*@*']) {
    const result = spawnSync(process.execPath, [...args, '--doctor'], {
      env: {
        PITESER_DATA_DIR: directory,
        HOME: tmpdir(),
        PITESER_CLI_HOME: directory,
        PITESER_CLI_PATH: [directory, dirname(process.execPath)].join(delimiter),
        PITESER_AWS_TARGETS: targets,
        AWS_ACCESS_KEY_ID: 'never-export',
        AWS_SECRET_ACCESS_KEY: 'never-export',
        AWS_SESSION_TOKEN: 'never-export',
        GH_TOKEN: 'never-export',
      },
      encoding: 'utf8',
      timeout: 6000,
    })
    assert.equal(result.status, 0)
    assert.match(result.stdout, /AWS CLI profile identities verified/)
    assert.match(result.stdout, /1 profile covering 2 regions/)
    assert.doesNotMatch(result.stdout + result.stderr, /123456789012|never-export/)
    const wildcard = targets === '*@*'
    if (wildcard) assert.match(result.stderr, /could not verify 1 selection/)
    else assert.equal(result.stderr, '')
    const discovery = wildcard ? 'configure list-profiles\nsts get-caller-identity\n' : ''
    assert.equal(
      await readFile(marker, 'utf8'),
      discovery + 'sts get-caller-identity\nec2 describe-regions\n',
    )
    await rm(marker)
  }
  await assert.rejects(stat(join(directory, 'events.sqlite')), { code: 'ENOENT' })
})
