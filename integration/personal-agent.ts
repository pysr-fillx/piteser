import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { ToolAudit } from '@piteser/core/audit'
import { type PersonalAgent } from '@piteser/telegram/personal'
import { personalAgent } from '../apps/web/server/personal-agent.ts'
import { samplePersonal } from '../demo/personal.ts'

const base = '/api/telegram-personal'
const target = { accountId: '401', roomId: '-402' }
async function setup(t: TestContext, agent: PersonalAgent) {
  const scribe = samplePersonal()
  t.after(() => scribe.close())
  const auth = { session: 'device one', active: () => true, agent }
  const other = { ...auth, session: 'device two' }
  const post = (path: string, body: object, device = auth) =>
    scribe.request('POST ' + base + path, { ...target, ...body }, device)
  const grant = (approve: boolean) => post('/access', { approve })
  await scribe.request('GET ' + base, undefined, auth)
  await scribe.request('GET ' + base, undefined, other)
  const allowed = await grant(true)
  assert.ok('room' in allowed && allowed.room.approved)
  const history = await post('/messages', {})
  assert.ok('messages' in history)
  const { id, contextVersion } = history.messages.at(-1)!
  assert.ok(contextVersion)
  const request = {
    provider: 'cod',
    task: 'ask',
    consent: true,
    prompt: 'When is the review?',
    messages: [{ id, contextVersion }],
    accessVersion: allowed.room.accessVersion,
  }
  return { post, request, grant, auth, other, scribe }
}

test('private tool shares only the selected text and direction with the chosen provider', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'private-agent-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const seen: unknown[] = []
  const { post, request, other, grant, auth } = await setup(
    t,
    personalAgent(directory, async (provider, input) => {
      seen.push({ provider, ...JSON.parse(input) })
      return 'The review is at three.'
    }),
  )
  const ask = (overrides: object = {}) => post('/agent', { ...request, ...overrides })
  await assert.rejects(ask({ consent: false }), { status: 403 })
  await assert.rejects(ask({ accessVersion: '0'.repeat(64) }), { status: 403 })
  await assert.rejects(
    ask({ messages: [{ id: '2', contextVersion: request.messages[0]!.contextVersion }] }),
    { status: 403 },
  )
  await assert.rejects(ask({ messages: [...request.messages, ...request.messages] }))
  await assert.rejects(ask({ provider: 'sh' }))
  await assert.rejects(ask({ approve: true }))
  await assert.rejects(ask({ task: 'send' }))
  await assert.rejects(ask({ roomId: '403' }), { status: 403 })
  await assert.rejects(post('/agent', request, other), { status: 403 })
  await post('/messages', {}, other)
  await assert.rejects(post('/agent', request, other), { status: 403 })
  assert.deepEqual(seen, [])
  assert.deepEqual(await ask(), { answer: 'The review is at three.' })
  assert.deepEqual(seen, [
    {
      provider: 'cod',
      prompt: request.prompt,
      task: 'Answer the owner privately.',
      messages: [{ text: 'See you in the studio at three.', outgoing: false }],
    },
  ])
  await ask({ provider: 'claudeo', consent: false, messages: [] })
  assert.deepEqual(seen[1], {
    provider: 'claudeo',
    prompt: request.prompt,
    task: 'Answer the owner privately.',
    messages: [],
  })
  await grant(false)
  await grant(true)
  await post('/messages', {}, auth)
  await assert.rejects(ask(), { status: 403 })
  const audit = new ToolAudit(directory)
  try {
    const calls = audit.recent()
    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.tool, 'telegram_personal_read')
    assert.equal(calls[0]?.actorId, 'owner')
    assert.equal(calls[0]?.agentId, 'investigator')
    assert.equal(calls[0]?.audience, 'private')
    assert.equal(calls[0]?.outcome, 'allowed')
    assert.doesNotMatch(JSON.stringify(calls), /studio|three|review|Mira|device one/)
  } finally {
    audit.close()
  }
})

test('an agent draft can only be sent once after the originating device reviews it', async (t) => {
  const proposed = 'I will bring the samples.'
  const { post, request, other } = await setup(t, async () => proposed)
  const draft = () => post('/agent', { ...request, task: 'draft' })
  const before = await draft()
  assert.ok('revision' in before)
  assert.equal(before.text, proposed)
  assert.equal(before.room.id, target.roomId)
  assert.doesNotMatch(JSON.stringify(await post('/messages', {})), /bring the samples/)
  await assert.rejects(post('/decide', { revision: before.revision, approve: true }, other), {
    status: 409,
  })
  await post('/decide', { revision: before.revision, approve: false })
  await assert.rejects(post('/decide', { revision: before.revision, approve: true }), {
    status: 409,
  })
  const next = await draft()
  assert.ok('revision' in next)
  const confirm = () => post('/decide', { revision: next.revision, approve: true })
  await confirm()
  await assert.rejects(confirm(), { status: 409 })
  const history = await post('/messages', {})
  assert.ok('messages' in history)
  assert.equal(history.messages.filter((message) => message.text === proposed).length, 1)
})

test('revoking access while a model is running aborts it and prevents a late draft', async (t) => {
  const active = Promise.withResolvers<AbortSignal>()
  const answer = Promise.withResolvers<string>()
  const { post, request, other, scribe } = await setup(t, async ({ signal }) => {
    active.resolve(signal)
    return answer.promise
  })
  const notices: string[] = []
  scribe.subscribe(({ type }) => notices.push(type))
  const pending = post('/agent', { ...request, task: 'draft' })
  const signal = await active.promise
  await post('/access', { approve: false }, other)
  assert.ok(signal.aborted)
  answer.resolve('A late draft')
  await assert.rejects(pending, { status: 403 })
  assert.deepEqual(notices, ['room.revoked'])
})

test('provider adapters keep data out of arguments, child environment, and errors', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-launchers-'))
  const original = process.env
  t.after(async () => {
    process.env = original
    await rm(directory, { recursive: true, force: true })
  })
  process.env = {
    ...original,
    PITESER_PROVIDER_PATH: directory,
    PITESER_TEST_SECRET: 'listener-only',
  }
  for (const provider of ['cod', 'claudeo'] as const) {
    const executable = join(directory, provider)
    const report = join(directory, 'report')
    await writeFile(
      executable,
      '#!' +
        process.execPath +
        '\n' +
        "const fs=require('node:fs');fs.writeFileSync(" +
        JSON.stringify(report) +
        ",JSON.stringify({cwd:process.cwd(),args:process.argv.slice(2),stdin:JSON.parse(fs.readFileSync(0,'utf8')),leaked:!!process.env.PITESER_TEST_SECRET}));console.log('ok')",
      { mode: 0o700 },
    )
    const params = {
      provider,
      task: 'ask' as const,
      prompt: 'Test instruction',
      messages: [{ text: 'Selected input', outgoing: true }],
      signal: AbortSignal.timeout(5000),
    }
    const run = personalAgent(directory)
    assert.equal(await run(params), 'ok')
    const { args, cwd, stdin, leaked } = JSON.parse(await readFile(report, 'utf8'))
    assert.equal(leaked, false)
    assert.notEqual(cwd, process.cwd())
    assert.doesNotMatch(JSON.stringify(args), /Test instruction|Selected input/)
    assert.deepEqual(stdin.messages, params.messages)
    assert.ok(args.includes(provider === 'cod' ? '--ephemeral' : '--no-session-persistence'))
    assert.ok(args.includes(provider === 'cod' ? 'shell_tool' : '--strict-mcp-config'))
    if (provider === 'claudeo') assert.equal(args[args.indexOf('--tools') + 1], '')
    await writeFile(
      executable,
      '#!' + process.execPath + "\nconsole.error('private failure');process.exit(1)",
    )
    await assert.rejects(run(params), { status: 503, message: /^The agent could not finish\./ })
  }
})
