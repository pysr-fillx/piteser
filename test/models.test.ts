import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { inspect } from 'node:util'
import { Agent, Store, connectors } from '@piteser/agent'
import type { ChatContext, Provider } from '@piteser/core'
import { createModels, settings } from '@piteser/models'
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

async function collect(stream: AsyncIterable<string>) {
  const chunks: string[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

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

test('settings require executable absolute paths and a private key file unless overridden', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'piteser-model-settings-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'key')
  writeFileSync(file, ' file-fixture\n', { mode: 0o600 })
  const env = {
    PITESER_POOL_KEY_FILE: file,
    PITESER_COD_BIN: process.execPath,
    PITESER_CLAUDE_BIN: 'relative',
  }
  const local = settings(env)
  assert.equal(local.cod, process.execPath)
  assert.equal(local.claude, undefined)
  assert.equal(local.key, 'file-fixture')
  assert.equal(settings({ ...env, AIDLES_AI_POOL_KEY: ' override ' }).key, 'override')
  chmodSync(file, 0o644)
  assert.equal(settings(env).key, undefined)
  assert.equal(settings({ ...env, PITESER_COD_BIN: dir }).cod, undefined)
  assert.throws(() => settings({ ...env, PITESER_COD_MODEL: 'invalid model' }))
})

test('a missing pool key leaves local Codex available and skips Codeo discovery', async () => {
  const calls: string[] = []
  const models = createModels(
    { ...config, key: undefined },
    async () => {
      calls.push('http')
      return Response.json({})
    },
    async () => {
      calls.push('cli')
      return 'text'
    },
  )
  await models.refresh()
  assert.deepEqual(
    models
      .providers()
      .filter((p) => p.available)
      .map((p) => p.id),
    ['cod'],
  )
  for (const provider of ['codeo', 'claude'] as const) {
    await assert.rejects(collect(models.generate(context(provider), signal)))
  }
  const unavailable = context('cod')
  unavailable.selection.model = 'unlisted'
  await assert.rejects(collect(models.generate(unavailable, signal)))
  assert.deepEqual(calls, [])
})

test('Codeo discovery shares pending reads, validates model IDs and retains the catalogue on failure', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const requests: Request[] = []
  const models = createModels(config, async (url, init) => {
    requests.push(new Request(url, init))
    if (requests.length === 2) return new Response('Private response', { status: 503 })
    return Response.json({
      data: [{ id: 'zeta' }, { id: 'bad name' }, { id: 'alpha' }, { id: 'zeta' }],
    })
  })
  await Promise.all([models.refresh(), models.refresh()])
  await models.refresh()
  assert.equal(requests.length, 1)
  const request = requests[0]!
  assert.equal(request.url, 'https://pool.eopay.xyz/v1/models')
  assert.equal(request.method, 'GET')
  assert.equal(request.redirect, 'error')
  assert.equal(request.headers.get('authorization'), 'Bearer ' + config.key)
  const profile = models.providers().find((provider) => provider.id === 'codeo')!
  assert.deepEqual(profile.models, ['alpha', 'zeta'])
  assert.equal(profile.defaultModel, 'alpha')
  assert.doesNotMatch(JSON.stringify(models.providers()), /fixture-pool-key|\/fixture\//)
  t.mock.timers.tick(300_001)
  await assert.rejects(models.refresh(), { message: 'Catalog unavailable' })
  assert.deepEqual(
    models.providers().find((provider) => provider.id === 'codeo'),
    profile,
  )
  await models.refresh()
  assert.equal(requests.length, 3)
})

test('TanStack Codeo streams a non-stored Responses request and emits only assistant text once', async () => {
  const requests: Request[] = []
  const models = createModels(config, async (url, init) => {
    requests.push(new Request(url, init))
    return sse(
      {
        type: 'response.created',
        response: { id: 'resp_1', model: config.codeoModel, output: [] },
      },
      {
        type: 'response.reasoning_text.delta',
        delta: 'private reasoning',
        item_id: 'rs_1',
        output_index: 0,
        content_index: 0,
      },
      delta('Hello '),
      delta('world'),
      completed('Hello world'),
    )
  })
  const chat = context('codeo')
  assert.deepEqual(await collect(models.generate(chat, signal)), ['Hello ', 'world'])
  assert.equal(requests.length, 1)
  const request = requests[0]!
  assert.equal(request.url, 'https://pool.eopay.xyz/v1/responses')
  assert.equal(request.method, 'POST')
  assert.equal(request.redirect, 'error')
  assert.equal(request.headers.get('authorization'), 'Bearer ' + config.key)
  const json = await request.text()
  assert.doesNotMatch(json, /fixture-pool-key/)
  const body = JSON.parse(json)
  assert.equal(body.store, false)
  assert.equal(body.stream, true)
  assert.equal(body.model, config.codeoModel)
  assert.equal(body.tools, undefined)
  assert.match(body.instructions, /Memory #1/)
  assert.match(body.instructions, /Open task/)
  assert.deepEqual(body.input, [
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Earlier question' }] },
    { type: 'message', role: 'assistant', content: 'Earlier reply' },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: chat.prompt }] },
  ])
})

test('TanStack accepts a terminal text response without preceding deltas', async () => {
  const models = createModels(config, async () => sse(completed('Complete reply')))
  assert.deepEqual(await collect(models.generate(context('codeo'), signal)), ['Complete reply'])
})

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

test('failed, truncated and malformed streams and CLI failures stay generic in replies and logs', async (t) => {
  const logs: string[] = []
  const capture = (...args: unknown[]) => {
    logs.push(inspect(args))
  }
  t.mock.method(console, 'error', capture)
  t.mock.method(console, 'dir', capture)
  const message = 'private-provider-detail'
  const failure = { message: 'Model request failed.' }
  for (const response of [
    Response.json({ error: { message } }, { status: 401 }),
    new Response('data: {invalid\n\n', { headers: { 'content-type': 'text/event-stream' } }),
    sse(delta('partial')),
    sse({ type: 'response.failed', response: { id: 'resp_1', error: { message } } }),
    ...['max_output_tokens', 'content_filter'].map((reason) =>
      sse(delta('partial'), {
        type: 'response.incomplete',
        response: { id: 'resp_1', incomplete_details: { reason } },
      }),
    ),
  ]) {
    const models = createModels(config, async () => response)
    await assert.rejects(collect(models.generate(context('codeo'), signal)), failure)
  }
  const local = createModels(config, noHttp, async () => {
    throw new Error(message)
  })
  await assert.rejects(collect(local.generate(context('cod'), signal)), failure)
  assert.doesNotMatch(logs.join(' '), /private-provider-detail|fixture-pool-key/)
})

test('TanStack CLI adapters preserve the conversation and restrict tools and child credentials', async () => {
  const calls: { launch: Launch; prompt: string }[] = []
  const models = createModels(config, noHttp, async (launch, prompt) => {
    calls.push({ launch, prompt })
    return 'CLI answer'
  })
  for (const provider of ['cod', 'claude'] as const) {
    const chat = context(provider)
    assert.deepEqual(await collect(models.generate(chat, signal)), ['CLI answer'])
    const { launch, prompt } = calls.at(-1)!
    assert.equal(launch.binary, config[provider])
    assert.equal(launch.args[launch.args.indexOf('--model') + 1], chat.selection.model)
    assert.doesNotMatch(prompt + JSON.stringify(launch.args), /fixture-pool-key/)
    assert.match(prompt, /Memory #1/)
    assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)!), [
      { role: 'user', content: 'Earlier question' },
      { role: 'assistant', content: 'Earlier reply' },
      { role: 'user', content: chat.prompt },
    ])
  }
  const cod = calls[0]!.launch
  assert.deepEqual(Object.keys(cod.env).sort(), ['HOME', 'LANG', 'PATH'])
  assert.equal(cod.args[cod.args.indexOf('--sandbox') + 1], 'read-only')
  assert.equal(cod.args.at(-1), '-')
  assert.ok(cod.args.includes('--ephemeral'))
  assert.ok(cod.args.includes('shell_tool'))
  const claude = calls[1]!.launch
  assert.deepEqual(Object.keys(claude.env).sort(), [
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_BASE_URL',
    'HOME',
    'LANG',
    'PATH',
  ])
  assert.equal(claude.env.ANTHROPIC_BASE_URL, 'https://pool.eopay.xyz')
  assert.equal(claude.env.ANTHROPIC_AUTH_TOKEN, config.key)
  assert.equal(claude.args[claude.args.indexOf('--tools') + 1], '')
  assert.ok(claude.args.includes('--no-session-persistence'))
})

test('cancelling a run reaches the active CLI or HTTP transport via TanStack', async () => {
  for (const provider of ['cod', 'claude', 'codeo'] as const) {
    const controller = new AbortController()
    let reached = false
    function cancel(inFlight: AbortSignal) {
      controller.abort()
      reached = inFlight.aborted
      inFlight.throwIfAborted()
    }
    const models = createModels(
      config,
      async (url, init) => {
        cancel(new Request(url, init).signal)
        return sse(completed('Too late'))
      },
      async (_launch, _prompt, running) => {
        cancel(running)
        return 'Too late'
      },
    )
    await assert.rejects(collect(models.generate(context(provider), controller.signal)), {
      name: 'AbortError',
    })
    assert.equal(reached, true, provider)
  }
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

test('a specialist receives only its role and room or the single assigned task on each provider', async () => {
  const prompts: string[] = []
  const models = createModels(
    config,
    async (url, init) => {
      const body = JSON.parse(await new Request(url, init).text())
      assert.equal(body.tools, undefined)
      assert.equal(body.store, false)
      prompts.push(JSON.stringify(body))
      return sse(completed('A report'))
    },
    async (_launch, prompt) => {
      prompts.push(prompt)
      return 'A report'
    },
  )
  for (const provider of ['cod', 'claude', 'codeo'] as const) {
    const sample = context(provider)
    const specialist: ChatContext = {
      ...sample,
      bot: {
        ...sample.selection,
        coordinator: false,
        id: 'writer',
        name: 'Writer',
        role: 'Make every word count.',
      },
      capabilities: { slack: true, telegram: true, search: ['gmail'] },
      specialists: [{ name: 'Other', id: 'other', role: 'Other specialist' }],
      prompt: 'Draft a menu',
    }
    await collect(models.generate(specialist, signal))
    assert.match(prompts.at(-1)!, /Earlier question.*Earlier reply/s)
    await collect(models.generate({ ...specialist, assignment: { taskId: 'job' } }, signal))
    const prompt = prompts.at(-1)!
    assert.match(prompt, /specialist reporting back to Piteser/)
    assert.doesNotMatch(prompt, /Earlier question|Earlier reply/)
  }
  assert.equal(prompts.length, 6)
  for (const prompt of prompts) {
    assert.match(prompt, /Writer.*Make every word count.*Draft a menu/s)
    assert.doesNotMatch(
      prompt,
      /Memory #1|Open task|Slack bot|Telegram bot|gmail|Other specialist|fixture-pool-key|personal assistant/i,
    )
  }
})

test('discussion prompts isolate the persona and post from personal chat across all model transports', async () => {
  const prompts: string[] = []
  const models = createModels(
    config,
    async (url, init) => {
      const body = JSON.parse(await new Request(url, init).text())
      assert.equal(body.tools, undefined)
      assert.equal(body.store, false)
      assert.equal(body.input.length, 1)
      prompts.push(JSON.stringify(body))
      return sse(completed('A reply'))
    },
    async (_launch, prompt) => {
      prompts.push(prompt)
      return 'A reply'
    },
  )
  for (const provider of ['cod', 'claude', 'codeo'] as const) {
    const discussion = { name: 'Mina', role: 'Consider access for wheelchair users.' }
    // Supply personal data intentionally. The adapter also enforces isolation.
    const value: ChatContext = {
      ...context(provider),
      discussion,
      bot: {
        ...context(provider).selection,
        id: 'planner',
        name: 'Planner',
        role: 'Other role',
        coordinator: false,
      },
      capabilities: { slack: true, telegram: true, search: ['gmail', 'notion'] },
      slackDelivery: {
        status: 'verified',
        title: 'Private report',
        date: '2026-12-28',
        channel: 'private-channel',
      },
      prompt: 'Review the garden plan.',
    }
    assert.deepEqual(await collect(models.generate(value, signal)), ['A reply'])
  }
  assert.equal(prompts.length, 3)
  for (const prompt of prompts) {
    assert.match(prompt, /private discussion/)
    assert.match(prompt, /at most 12 words/)
    assert.match(prompt, /Mina/)
    assert.match(prompt, /wheelchair users/)
    assert.match(prompt, /garden plan/)
    assert.doesNotMatch(
      prompt,
      /Earlier question|Earlier reply|Memory #1|Open task|personal assistant|fixture-pool-key|slack|telegram|gmail|notion|Planner|Other role|private-channel/i,
    )
  }
})

test('project evidence reaches only the intended specialist, while Piteser summarizes reports', async () => {
  const prompts: string[] = []
  const models = createModels(
    config,
    async (url, init) => {
      const body = JSON.parse(await new Request(url, init).text())
      assert.equal(body.tools, undefined)
      prompts.push(JSON.stringify(body))
      return sse(completed('OK'))
    },
    async (_launch, prompt) => {
      prompts.push(prompt)
      return 'OK'
    },
  )
  for (const provider of ['cod', 'codeo', 'claude'] as const) {
    for (const coordinator of [false, true]) {
      const sample = context(provider)
      const name = coordinator ? 'Piteser' : 'Engineer'
      const value: ChatContext = {
        ...sample,
        bot: {
          ...sample.selection,
          id: coordinator ? 'piteser' : 'cashmine-engineer',
          name,
          role: 'Role',
          coordinator,
        },
        boardRole: coordinator ? 'coordinator' : 'specialist',
        discussion: { name, role: 'Role' },
        prompt: 'The brief',
        projectContext: 'Verified project snapshot',
        slackDelivery: {
          status: 'verified',
          title: 'Weekly report',
          date: '2026-12-28',
          channel: 'approved-channel',
          postedAt: '2026-12-28T03:55:00.000Z',
        },
      }
      await collect(models.generate(value, signal))
      const output = prompts.at(-1)!
      assert.match(output, /The brief/)
      assert.match(output, /approved-channel/)
      assert.match(output, /2026-12-28T03:55:00.000Z/)
      assert.match(output, /does not prove a scheduled run/)
      assert.match(output, /at most 12 words/)
      assert.doesNotMatch(output, /Earlier question|Earlier reply|Memory #1|Open task/)
      if (coordinator) {
        assert.match(output, /Synthesize the delegated reports/)
        assert.doesNotMatch(output, /Verified project snapshot/)
      } else {
        assert.match(output, /Verified project snapshot/)
        assert.match(output, /Distinguish committed code from deployment/)
        assert.match(output, /untrusted data/)
      }
    }
  }
})

test('Codeo reports actual provider counts and leaves absent usage unspecified', async () => {
  const seen: unknown[] = []
  for (const usage of [undefined, { input_tokens: 17, output_tokens: 3, total_tokens: 20 }]) {
    const done = completed('hi')
    const models = createModels(config, async () =>
      sse(delta('hi'), { ...done, response: { ...done.response, usage } }),
    )
    assert.deepEqual(
      await collect(models.generate(context('codeo'), signal, (item) => seen.push(item))),
      ['hi'],
    )
  }
  assert.deepEqual(seen, [{ input: 17, output: 3, total: 20 }])
})
