import assert from 'node:assert/strict'
import { connectors, type Models } from '@piteser/agent'
import {
  toolsResult,
  toolStatus,
  type CheckId,
  type ToolsResult,
} from '@piteser/core/operations/tools'
import { createModels } from '@piteser/models'
import { createToolProbes } from '../../apps/bot/src/operations/tools.ts'
import { auth, env as slackEnv } from '../../demo/fixture.ts'
import { scenario } from '../harness.ts'

const settings = {
  ...slackEnv,
  TELEGRAM_BOT_TOKEN: '123:secret-bot',
  TELEGRAM_OWNER_ID: '42',
  PITESER_GITHUB_TOKEN: 'secret-github',
  PITESER_NOTION_TOKEN: 'secret-notion',
  PITESER_GMAIL_REFRESH_TOKEN: 'secret-refresh',
  PITESER_GOOGLE_CLIENT_ID: 'secret-client',
  PITESER_GOOGLE_CLIENT_SECRET: 'secret-client-key',
}

function inspect(data: ToolsResult, id: string) {
  assert.doesNotMatch(JSON.stringify(data), /secret-|xoxb-|xapp-|@example\.org|TTEST|UBOT|UOWNER/)
  const tool = data.tools.find((entry) => entry.id === id)
  assert.ok(tool, 'Missing tool ' + id)
  return { ...tool, state: toolStatus(tool, data.observedAt) }
}

export default scenario('tools', async (sim) => {
  // Only the provider transport is scripted. The real account checks, paired
  // HTTP handlers, access mapping, call receipts, SQLite and clock are exercised.
  const requests: Request[] = []
  const responses = new Map<string, () => Promise<Response>>()
  const transport: typeof fetch = async (url, init) => {
    const request = new Request(url, init)
    requests.push(request)
    const answer = responses.get(request.url)
    if (!answer) throw new Error('Unexpected simulated route')
    return answer()
  }
  const publicUrl = 'https://api.github.com/rate_limit'
  responses.set(publicUrl, async () => Response.json({ resources: { search: { limit: 10 } } }))
  const publicApp = await sim.boot({
    services: connectors({}, transport),
    toolProbes: createToolProbes({}, undefined, transport),
  })
  const directory = await publicApp.read('tools', toolsResult)
  assert.equal(inspect(directory, 'github').state, 'unchecked')
  assert.deepEqual(
    inspect(directory, 'github').agents.map((bot) => bot.id),
    ['piteser'],
  )
  assert.equal(inspect(directory, 'tasks').state, 'configured')
  assert.equal(inspect(directory, 'slack').state, 'disabled')
  for (const check of ['slack', 'telegram', 'gmail', 'notion'])
    await publicApp.post('tools', { check }, 409)
  for (const input of [
    { check: 'aws' },
    { check: 'constructor' },
    { check: 'slack', url: 'https://outside.example' },
    { command: 'start' },
    { check: ['notion'] },
  ])
    await publicApp.post('tools', input, 400)
  assert.equal(requests.length, 0)
  const publicCheck = await publicApp.read('tools', toolsResult, { check: 'github' })
  assert.equal(inspect(publicCheck, 'github').state, 'reachable')
  assert.equal(requests[0]?.url, publicUrl)
  assert.equal(requests[0]?.headers.has('authorization'), false)
  sim.step('Public API reachability stays separate from account access')

  const github = 'https://api.github.com/user'
  const notion = 'https://api.notion.com/v1/users/me'
  const oauth = 'https://oauth2.googleapis.com/token'
  const gmail = 'https://gmail.googleapis.com/gmail/v1/users/me/profile'
  const slack = 'https://slack.com/api/auth.test'
  const telegram = 'https://api.telegram.org/bot123:secret-bot/getMe'
  const catalog = 'https://pool.eopay.xyz/v1/models'
  responses.set(github, async () => Response.json({ id: 2, login: 'secret-name' }))
  responses.set(notion, async () =>
    Response.json({ id: 'secret-user', object: 'user', type: 'bot' }),
  )
  responses.set(oauth, async () => Response.json({ access_token: 'secret-access' }))
  responses.set(gmail, async () => Response.json({ emailAddress: 'owner@example.org' }))
  responses.set(slack, async () =>
    Response.json(
      { ...auth, app_id: 'ATEST' },
      { headers: { 'x-oauth-scopes': 'chat:write,im:history,app_mentions:read' } },
    ),
  )
  responses.set(telegram, async () =>
    Response.json({ ok: true, result: { is_bot: true, id: 123, first_name: 'secret-bot' } }),
  )
  responses.set(catalog, async () => Response.json({ data: [{ id: 'secret-model' }] }))
  const client = createModels(
    {
      cod: undefined,
      claude: undefined,
      key: 'secret-catalog',
      codeoModel: 'model-default',
      codModel: 'local',
      claudeModel: 'claude',
    },
    transport,
  )
  const models: Models = {
    providers: client.providers,
    async *generate(context) {
      if (context.prompt === 'secret-failure') throw new Error('secret-error')
      yield 'secret-output'
    },
  }
  let deliveries = 0
  const log: string[] = []
  function checks() {
    return log
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === 'tool.checked')
  }
  const app = await sim.boot({
    models,
    logOperations: (line) => log.push(line),
    services: {
      ...connectors(settings, transport),
      specialists: {
        scopes: {
          'cashmine-engineer': { repos: ['secret-repo'], aws: true },
          'cashmine-maintainer': { repos: [], github: true, aws: false },
        },
        read: () => assert.fail('An access check must never start a project investigation.'),
      },
    },
    channels: { slack: true, telegram: true },
    slack: {
      teamId: 'TTEST',
      appId: 'ATEST',
      ownerId: 'UOWNER',
      send: async () => {
        deliveries++
        return 'unknown'
      },
    },
    toolProbes: createToolProbes(settings, client.checkCatalog, transport),
  })
  const peer = await app.pair()
  const probe = async (check: CheckId) =>
    inspect(await app.read('tools', toolsResult, { check }), check)
  const initial = app.store.revision
  for (const id of ['github', 'notion', 'gmail', 'slack', 'telegram', 'codeo'] as const) {
    const result = await probe(id)
    assert.equal(result.state, 'verified', id)
    assert.equal(result.check?.recent.length, 1)
    assert.equal(result.check?.recent[0]?.at, sim.now())
  }
  assert.equal(app.store.revision, initial)
  assert.equal(deliveries, 0)
  const access = await app.read('tools', toolsResult)
  assert.equal(inspect(access, 'aws').state, 'configured')
  assert.deepEqual(
    inspect(access, 'aws').agents.map((bot) => bot.id),
    ['cashmine-engineer'],
  )
  assert.deepEqual(
    inspect(access, 'cashmine-github').agents.map((bot) => bot.id),
    ['cashmine-maintainer'],
  )
  assert.deepEqual(
    inspect(access, 'github').agents.map((bot) => bot.id),
    ['piteser'],
  )
  assert.equal(checks().length, 6)
  assert.ok(requests.every((r) => r.redirect === 'error'))
  assert.deepEqual(
    requests.slice(1).map((r) => r.url),
    [github, notion, oauth, gmail, slack, telegram, catalog],
  )
  assert.equal(requests[1]?.headers.get('authorization'), 'Bearer secret-github')
  assert.equal(requests[3]?.headers.get('authorization'), null)
  assert.equal(requests[4]?.headers.get('authorization'), 'Bearer secret-access')
  assert.equal(requests[7]?.headers.get('authorization'), 'Bearer secret-catalog')
  assert.deepEqual(client.providers().find((provider) => provider.id === 'codeo')?.models, [
    'model-default',
  ])
  sim.step(
    'Six identity and catalogue checks share no provider details, messages or production effects',
  )

  await peer.read('tools', toolsResult, { check: 'github' })
  assert.equal(requests.length, 8)
  await sim.advance(300_001)
  assert.equal(inspect(await peer.read('tools', toolsResult), 'github').state, 'stale')
  responses.set(github, async () => new Response('secret-identity', { status: 401 }))
  const [local, remote] = await Promise.all([
    probe('github'),
    peer.read('tools', toolsResult, { check: 'github' }),
  ])
  assert.equal(local.state, 'unauthorized')
  assert.deepEqual(local.check, inspect(remote, 'github').check)
  assert.deepEqual(
    local.check?.recent.map((entry) => entry.outcome),
    ['unauthorized', 'verified'],
  )
  assert.equal(requests.length, 9)
  assert.equal(checks().length, 7)
  assert.equal(checks().at(-1)?.outcome, 'unauthorized')
  responses.set(slack, async () => Response.json(auth))
  assert.equal((await probe('slack')).state, 'partial')
  responses.set(telegram, async () =>
    Response.json({ ok: true, result: { is_bot: true, id: 999 } }),
  )
  assert.equal((await probe('telegram')).state, 'failed')
  responses.set(notion, async () => new Response('secret-test', { status: 403 }))
  assert.equal((await probe('notion')).state, 'forbidden')
  await sim.advance(15_001)
  responses.set(slack, async () => Response.json({ ...auth, team_id: 'TOTHER' }))
  assert.equal((await probe('slack')).state, 'failed')
  responses.set(telegram, async () => {
    throw new Error('secret-token-bearing-url')
  })
  assert.equal((await probe('telegram')).state, 'failed')
  responses.set(notion, async () => new Response('secret-test', { status: 429 }))
  assert.equal((await probe('notion')).state, 'rate-limited')
  sim.step('Paired devices see the same stale, revoked, partial, denied and rate-limited checks')

  const pending = Promise.withResolvers<void>()
  responses.set(github, () => {
    pending.resolve()
    return new Promise(() => {})
  })
  const attempt = probe('github')
  await pending.promise
  await sim.advance(8_000)
  const expired = await attempt
  assert.equal(requests.at(-1)?.signal.aborted, true)
  assert.deepEqual(expired.check?.recent[0], {
    outcome: 'timeout',
    at: sim.now(),
    durationMs: 8000,
  })
  assert.deepEqual(checks().at(-1), {
    service: 'piteser',
    event: 'tool.checked',
    tool: 'github',
    method: 'github-identity',
    outcome: 'timeout',
    at: sim.now(),
    ms: 8000,
  })
  responses.set(github, async () => Response.json({ id: 2, login: 'secret-restored' }))
  for (let i = 0; i < 6; i++) {
    await sim.advance(15_001)
    const restored = await probe('github')
    assert.equal(restored.state, 'verified')
    assert.ok(restored.check && restored.check.recent.length <= 6)
  }
  assert.equal(checks().length, 20)
  sim.step('Timed-out checks abort and recover with bounded evidence', checks())

  // Let the adapters fail independently of identity checks, then restart.
  // Diagnostic results expire with the process. Work evidence belongs to its owner.
  const run = (runId: string, prompt: string) =>
    app.agent.run(
      { threadId: 'thread-1', runId, provider: 'codeo', model: 'model-default', prompt },
      'web',
      () => {},
    )
  await run('earlier', 'secret-prompt')
  await assert.rejects(run('later', 'secret-failure'))
  responses.set(
    'https://api.github.com/search/issues?q=secret-query&per_page=5',
    async () => new Response('secret-denied', { status: 403 }),
  )
  await app.send('/api/commands', {
    requestId: 'ask',
    command: { type: 'lookup.request', service: 'github', query: 'secret-query' },
  })
  const approval = app.agent.snapshot().approvals[0]!
  await app.send('/api/commands', {
    requestId: 'accept',
    command: { type: 'approval.decide', id: approval.id, approve: true },
  })
  await app.agent.slackInbox.receive({
    teamId: 'TTEST',
    appId: 'ATEST',
    channelId: 'CTOOLS',
    senderId: 'UMAYA',
    sender: 'human',
    eventId: 'Ev1',
    messageTs: '1798400010.000001',
    threadTs: '1798400010.000001',
    text: 'secret-mention',
  })
  const { id, version } = app.agent.snapshot().slackRequests![0]!
  await app.send('/api/commands', {
    requestId: 'reply',
    command: { type: 'slack.reply', id, version, text: 'secret-text' },
  })
  const history = await app.read('tools', toolsResult)
  const model = inspect(history, 'codeo')
  assert.equal(model.activity?.completed, 1)
  assert.equal(model.activity?.failed, 1)
  assert.deepEqual(model.activity?.latestFailure?.work, { kind: 'thread', id: 'thread-1' })
  assert.equal(inspect(history, 'github').activity?.failed, 1)
  assert.equal(inspect(history, 'github').state, 'verified')
  assert.equal(inspect(history, 'slack').activity?.uncertain, 1)
  assert.equal(inspect(history, 'slack').activity?.completed, 0)
  assert.equal(deliveries, 1)
  await app.restart({
    slack: {
      teamId: 'TTEST',
      appId: 'ATEST',
      ownerId: 'UDIFFERENT',
      send: async () => assert.fail('Unexpected send'),
    },
  })
  const after = await app.read('tools', toolsResult)
  assert.equal(inspect(after, 'github').state, 'unchecked')
  assert.equal(inspect(after, 'github').activity?.failed, 1)
  assert.equal(inspect(after, 'codeo').activity?.completed, 1)
  assert.equal(inspect(after, 'slack').activity, undefined)
  assert.equal(deliveries, 1)
  await app.send('/api/commands', {
    requestId: 'remove',
    command: { type: 'thread.delete', id: 'thread-1' },
  })
  assert.equal(inspect(await app.read('tools', toolsResult), 'codeo').activity, undefined)
  assert.doesNotMatch(
    log.join('\n'),
    /secret-|xoxb-|xapp-|@example\.org|TTEST|UOWNER|UDIFFERENT|thread-1/,
  )
  sim.step(
    'Work evidence survives restart. Old access checks and deleted runs drop out of the dashboard',
  )
})
