import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { test } from 'node:test'
import { Agent, Store, connectors } from '@piteser/agent'
import type { ChatContext, Provider } from '@piteser/core'
import { createModels } from '@piteser/models'
import { execute, type Launch } from '../packages/models/src/cli.ts'

const config = {
  cod: '/fixture/cod',
  claude: '/fixture/claude',
  key: 'fixture-pool-key',
  codModel: 'model-cod',
  codeoModel: 'model-codeo',
  claudeModel: 'model-claude',
}
const signal = new AbortController().signal
const noHttp: typeof fetch = async () => assert.fail('Unexpected HTTP request')

function context(provider: Provider): ChatContext {
  return {
    selection: { provider, model: 'model-' + provider },
    threadId: 'thread',
    runId: 'run',
    history: [{ prompt: 'Earlier question', reply: 'Earlier reply' }],
    prompt: 'What next?',
    memories: ['Memory #1'],
    tasks: ['Open task'],
  }
}

function sse(...events: object[]) {
  const data = events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('')
  return new Response(data + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  })
}
function delta(text: string) {
  return {
    type: 'response.output_text.delta',
    item_id: 'msg_1',
    output_index: 0,
    content_index: 0,
    delta: text,
  }
}
function completed(text: string) {
  const content = [{ type: 'output_text', text }]
  return {
    type: 'response.completed',
    response: {
      id: 'resp_1',
      model: config.codeoModel,
      status: 'completed',
      output: [{ type: 'message', id: 'msg_1', role: 'assistant', content }],
    },
  }
}

test('only a completed Codeo response can propose an action, even when partial JSON parses', async (t) => {
  const action = { kind: 'task', title: 'Write notes' }
  const text = JSON.stringify({ piteser: action })
  const terminal = [
    {
      type: 'response.incomplete',
      response: { id: 'resp_1', incomplete_details: { reason: 'max_output_tokens' } },
    },
    completed(text),
  ]
  const models = createModels(config, async () => sse(delta(text), terminal.shift()!))
  const agent = new Agent(new Store(':memory:'), models, connectors({}, noHttp))
  t.after(() => agent.close())
  const { selection, prompt, threadId, runId } = context('codeo')
  const request = { ...selection, prompt, threadId, runId }
  const emitted: string[] = []
  const send = (chunk: string) => emitted.push(chunk)
  await assert.rejects(agent.run(request, 'web', send), { status: 502 })
  assert.equal(agent.store.read('thread', threadId)?.turns.at(-1)?.status, 'failed')
  assert.deepEqual(agent.snapshot().approvals, [])
  assert.deepEqual(emitted, [])
  await agent.run({ ...request, runId: 'retry' }, 'web', send)
  assert.deepEqual(
    agent.snapshot().approvals.map((approval) => approval.action),
    [action],
  )
  assert.deepEqual(agent.snapshot().tasks, [])
  assert.ok(!emitted.join('').includes(text))
})

function child(code: string): Launch {
  return { binary: process.execPath, args: ['-e', code], env: { FIXTURE: 'child' } }
}

test('CLI execution passes stdin in a disposable empty directory and excludes stderr', async () => {
  const launch = child(`
    const fs = require('node:fs')
    console.error('Private status')
    console.log(JSON.stringify({
      cwd: process.cwd(), files: fs.readdirSync('.'), input: fs.readFileSync(0,'utf8'), fixture: process.env.FIXTURE
    }))
  `)
  const input = 'First line\nUnicode อ่านแล้ว'
  const result = JSON.parse(await execute(launch, input, signal))
  assert.equal(result.input, input)
  assert.equal(result.fixture, 'child')
  assert.deepEqual(result.files, [])
  assert.match(basename(result.cwd), /^piteser-model-/)
  assert.equal(existsSync(result.cwd), false)
})

test('CLI execution rejects empty, oversized, unsuccessful and cancelled output', async () => {
  const failure = { message: 'Client returned no usable answer.' }
  for (const code of [
    "console.log('  ')",
    "console.log('x'.repeat(64001))",
    "console.log('Private');process.exitCode=2",
  ]) {
    await assert.rejects(execute(child(code), 'prompt', signal), failure)
  }
  await assert.rejects(
    execute(
      child("setTimeout(() => console.log('late'), 3000)"),
      'prompt',
      AbortSignal.timeout(75),
    ),
    failure,
  )
  await assert.rejects(execute(child("console.log('unused')"), 'prompt', AbortSignal.abort()), {
    name: 'AbortError',
  })
})

test('personal chat and follow-ups explain enabled Slack DMs without suggesting unavailable searches', async (t) => {
  const prompts: string[] = []
  const models = createModels(
    config,
    async (url, init) => {
      const body = JSON.parse(await new Request(url, init).text())
      assert.equal(body.tools, undefined)
      prompts.push(body.instructions)
      return sse(completed('Test reply'))
    },
    async (_launch, prompt) => {
      prompts.push(prompt)
      return 'Test reply'
    },
  )
  const agent = new Agent(new Store(':memory:'), models, connectors({}, noHttp), {
    slack: true,
    telegram: false,
  })
  t.after(() => agent.close())
  for (const provider of ['cod', 'claude', 'codeo'] as const) {
    const { selection } = context(provider)
    for (const [index, prompt] of ['check slack', 'check again'].entries())
      await agent.run(
        { ...selection, threadId: provider, runId: provider + index, prompt },
        'web',
        () => {},
      )
  }
  assert.equal(prompts.length, 6)
  for (const prompt of prompts) {
    assert.match(prompt, /Slack bot DMs are enabled.*Messages tab and send ping.*Pong!/)
    assert.match(prompt, /Available specialists .*Planner.*Reviewer/)
    assert.match(prompt, /"kind":"delegate","botId":"planner"/)
    assert.match(prompt, /cannot test or recheck delivery/)
    assert.match(prompt, /do not provide Slack workspace search, channel or message history/)
    assert.match(prompt, /Telegram bot DMs are disabled/)
    assert.match(prompt, /"service":"github"/)
    assert.match(prompt, /Searches require owner approval/)
    assert.doesNotMatch(prompt, /gmail|notion|fixture-pool-key/i)
  }
  const configured = new Agent(
    new Store(':memory:'),
    models,
    connectors(
      { PITESER_GMAIL_ACCESS_TOKEN: 'fixture-mail', PITESER_NOTION_TOKEN: 'fixture-notes' },
      noHttp,
    ),
    { slack: false, telegram: true },
  )
  t.after(() => configured.close())
  const { selection, threadId, runId, prompt } = context('cod')
  await configured.run({ ...selection, threadId, runId, prompt }, 'telegram', () => {})
  const updated = prompts.at(-1)!
  assert.match(updated, /Slack bot DMs are disabled/)
  assert.match(updated, /Telegram bot DMs are enabled/)
  assert.match(updated, /"service":"gmail"/)
  assert.match(updated, /"service":"notion"/)
  assert.doesNotMatch(updated, /fixture-mail|fixture-notes|Messages tab/)
})

test('X writing and review receive only the supplied release input on every transport', async () => {
  const prompts: string[] = []
  const models = createModels(
    config,
    async (url, init) => {
      const body = JSON.parse(await new Request(url, init).text())
      assert.equal(body.tools, undefined)
      assert.equal(body.store, false)
      assert.equal(body.input.length, 1)
      prompts.push(JSON.stringify(body))
      return sse(delta('OK'), completed('OK'))
    },
    async (_launch, prompt) => {
      prompts.push(prompt)
      return 'OK'
    },
  )
  for (const provider of ['cod', 'claude', 'codeo'] as const) {
    for (const review of [false, true]) {
      const input = {
        ...context(provider),
        projectContext: 'Private repository',
        discussion: { name: 'Mina', role: 'Board role' },
        product: 'CashMine',
        highlights: ['Screened highlights'],
        ...(review ? { post: 'Proposed post' } : {}),
      }
      let reply = ''
      for await (const chunk of models.releaseCopy(input.selection, input, signal)) reply += chunk
      assert.equal(reply, 'OK')
      const prompt = prompts.at(-1)!
      assert.match(prompt, /Screened highlights/)
      assert.equal(prompt.includes('Proposed post'), review)
      assert.match(prompt, review ? /PUBLISH/ : /Write a public X/)
      assert.doesNotMatch(
        prompt,
        /Earlier question|Earlier reply|Memory #1|Open task|private-channel|Private repository|Mina|Board role|fixture-pool-key/,
      )
    }
  }
})
