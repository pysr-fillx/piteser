import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { Hono } from 'hono'
import { agentsForProject, projectTeams } from '@piteser/core/participation'
import { EventStore } from '../apps/bot/src/store.ts'
import { decisionWorker } from '../apps/web/server/decisions.ts'
import { addWork } from '../apps/web/server/work.ts'
import { workDetail, workDirectory, workList } from '../apps/web/work-contract.ts'

const teams = [
  {
    project: 'shop',
    focus: 'Storefront and checkout',
    agents: ['engineer', 'qa'],
    models: { qa: 'test-model' },
  },
  { project: 'mobile', focus: 'Native app', agents: ['mobile', 'qa'], model: 'app-model' },
]
const env = {
  PITESER_WORK_AGENT_MODEL: 'general',
  PITESER_WORK_AGENT_URL: 'http://127.0.0.1/v1/chat/completions',
}
const definition = (project: string) => ({
  project,
  title: 'Evaluate a change',
  objective: 'Describe the expected impact.',
  priority: 'normal' as const,
  acceptanceCriteria: ['Explain the result.'],
})
async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-project-agents-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'teams.json')
  await writeFile(file, JSON.stringify(teams))
  const store = new EventStore(directory)
  t.after(() => store.close())
  const settings = { ...env, PITESER_WORK_PROJECTS_FILE: file }
  return { directory, settings, store }
}
const create = (project: string) => ({
  action: 'create' as const,
  definition: definition(project),
  commandId: randomUUID(),
  request: 'Private request body',
})

async function directoryView(app: Hono) {
  const response = await app.request('/api/work/agents')
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.doesNotMatch(
    JSON.stringify(body),
    /Private request|private-key|secret response|127\.0\.0\.1/,
  )
  return workDirectory.parse(body)
}

test('the directory combines configured teams and default projects without starting reviews', async (t) => {
  const { directory, settings, store } = await fixture(t)
  const worker = decisionWorker(directory, {
    ...settings,
    PITESER_WORK_AGENT_API_KEY: 'private-key',
    PITESER_WORK_DISCUSSION: 'on',
  })
  t.after(worker.stop)
  const app = new Hono()
  addWork(app, directory, null, worker)
  const before = await directoryView(app)
  assert.equal(before.discussionEnabled, true)
  assert.deepEqual(before.defaultProjects, [])
  assert.ok(before.agents.every((a) => !a.recent.length))
  assert.equal(new Set(before.agents.map((a) => a.id)).size, 6)
  assert.deepEqual(
    before.agents.find((a) => a.id === 'qa')?.assignments.map((a) => [a.project, a.model, a.local]),
    [
      ['shop', 'test-model', false],
      ['mobile', 'app-model', false],
      [null, 'general', false],
    ],
  )
  assert.deepEqual(before.agents.find((a) => a.id === 'exchange')?.assignments, [])
  store.saveWork(create('SHOP #42'), worker.models)
  const code = store.claimDecision('engineer')!
  store.finishDecision(code, { action: 'join', reason: 'secret response' })
  const first = await directoryView(app)
  assert.deepEqual(first.defaultProjects, [])
  assert.equal(first.agents.find((a) => a.id === 'engineer')?.recent[0]?.action, 'join')
  for (let i = 1; i <= 6; i++) store.saveWork(create('org/Shop #' + i), worker.models)
  const latest = await directoryView(app)
  assert.deepEqual(latest.defaultProjects, ['org/Shop'])
  assert.deepEqual(
    latest.agents.find((a) => a.id === 'design')?.recent.map((r) => r.workId),
    [7, 6, 5, 4, 3],
  )
  assert.deepEqual(latest.agents.find((a) => a.id === 'mobile')?.recent, [])
})

test('project rosters normalize PR suffixes, preserve namespaces and reject incomplete or ambiguous AI configuration', async (t) => {
  const { directory, settings } = await fixture(t)
  const parsed = projectTeams.parse(teams)
  const config = { defaultModel: 'shared', qa: 'role', projects: parsed }
  const roster = (project: string) => agentsForProject(project, config).map((a) => [a.key, a.model])
  assert.deepEqual(roster(' SHOP #123 '), [
    ['engineer@shop', 'shared'],
    ['qa@shop', 'test-model'],
  ])
  assert.deepEqual(roster('mobile'), [
    ['mobile@mobile', 'app-model'],
    ['qa@mobile', 'app-model'],
  ])
  assert.deepEqual(roster('org/shop #123'), [
    ['engineer@org/shop', 'shared'],
    ['design@org/shop', 'shared'],
    ['qa@org/shop', 'role'],
    ['investigator@org/shop', 'shared'],
  ])
  assert.throws(() => projectTeams.parse([...teams, { ...teams[0], project: 'SHOP #12' }]))
  assert.throws(() => projectTeams.parse([{ ...teams[0], agents: ['qa', 'qa'] }]))
  assert.throws(() => projectTeams.parse([{ ...teams[0], agents: ['invented'] }]))
  assert.throws(
    () => decisionWorker(directory, { ...settings, PITESER_WORK_AGENT_MODEL: '' }),
    /Missing project decision model/,
  )
})

test('every member of an AI project gets a tool-free decision, isolated from other projects and source text', async (t) => {
  const { directory, settings, store } = await fixture(t)
  const calls: string[] = []
  const worker = decisionWorker(directory, settings, async (_url, options) => {
    assert.ok(typeof options?.body === 'string')
    const body = JSON.parse(options.body)
    assert.equal(body.tools, undefined)
    assert.doesNotMatch(options.body, /Private request body|secret source text|eventId|senderId/)
    assert.equal(body.messages[0].role, 'system')
    assert.equal(body.messages[1].role, 'user')
    const data = JSON.parse(body.messages[1].content)
    assert.equal(data.project, 'Shop #42')
    assert.deepEqual(data.evidenceKinds, ['manual'])
    assert.deepEqual(data.workflowOutcomes, [])
    calls.push(body.model)
    return Response.json({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({ action: 'join', reason: 'I can contribute.' }),
          },
        },
      ],
    })
  })
  t.after(worker.stop)
  store.saveWork(create('Shop #42'), worker.models)
  store.appendLocal('manual', 'e', 'secret source text')
  store.saveWork(
    {
      action: 'link',
      commandId: randomUUID(),
      id: 1,
      version: 1,
      origin: { source: 'manual', accountId: 'local', eventId: 'e' },
      link: { role: 'evidence' },
    },
    worker.models,
  )
  await worker.refresh()
  assert.deepEqual(calls.sort(), ['general', 'test-model'])
  const app = new Hono()
  addWork(app, directory, null, worker)
  const detail = workDetail.parse(await (await app.request('/api/work/1')).json())
  assert.deepEqual(
    detail.agents.map((a) => [a.id, a.project, a.local, a.participation?.status]),
    [
      ['engineer', 'shop', false, 'joined'],
      ['qa', 'shop', false, 'joined'],
    ],
  )
  assert.ok(detail.agents.every((a) => a.history[1]?.action === 'superseded'))
  assert.throws(
    () =>
      store.saveParticipation(
        {
          commandId: randomUUID(),
          id: 1,
          version: 2,
          agentId: 'design',
          action: 'review',
          latest: null,
        },
        worker.models,
      ),
    /project team/,
  )
})

test('a private provider key file supplies only the authorization header', async (t) => {
  const { directory, settings, store } = await fixture(t)
  const file = join(directory, 'provider.key')
  const host = { ...settings, PITESER_WORK_AGENT_API_KEY_FILE: file }
  assert.throws(() => decisionWorker(directory, host), /Cannot read/)
  await writeFile(file, '  \n')
  assert.throws(() => decisionWorker(directory, host), /Invalid Work provider key file/)
  await writeFile(file, 'private-test-key\n')
  assert.throws(
    () => decisionWorker(directory, { ...host, PITESER_WORK_AGENT_API_KEY: 'other' }),
    /only one/,
  )
  const headers: (string | null)[] = []
  const worker = decisionWorker(directory, host, async (_url, options) => {
    headers.push(new Headers(options?.headers).get('authorization'))
    assert.ok(typeof options?.body === 'string')
    assert.doesNotMatch(options.body, /private-test-key/)
    return Response.json({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({ action: 'pass', reason: 'Outside scope.' }),
          },
        },
      ],
    })
  })
  t.after(worker.stop)
  store.saveWork(create('shop'), worker.models)
  await worker.refresh()
  assert.deepEqual(headers, ['Bearer private-test-key', 'Bearer private-test-key'])
  const app = new Hono()
  addWork(app, directory, null, worker)
  const detail = workDetail.parse(await (await app.request('/api/work/1')).json())
  assert.ok(detail.agents.every((a) => a.history[0]?.action === 'pass'))
  assert.doesNotMatch(JSON.stringify(detail), /private-test-key|provider\.key/)
})

test('a model switch permits a fresh decision and a pinned team rejects missing or different model IDs', async (t) => {
  const { directory, settings, store } = await fixture(t)
  const team = { project: 'shop', focus: 'Checkout', agents: ['qa'] }
  store.saveWork(create('shop'), {
    projects: projectTeams.parse([{ ...team, model: 'previous-model' }]),
  })
  const first = store.claimDecision('qa')!
  store.finishDecision(first, { action: 'watch', reason: 'Waiting for test results.' })
  const model = 'gpt-6-luna'
  await writeFile(
    settings.PITESER_WORK_PROJECTS_FILE,
    JSON.stringify([{ ...team, model, requireModelMatch: true }]),
  )
  let reported: string | undefined = 'another-model'
  const calls: string[] = []
  const worker = decisionWorker(directory, settings, async (_url, options) => {
    assert.ok(typeof options?.body === 'string')
    calls.push(JSON.parse(options.body).model)
    return Response.json({
      model: reported,
      choices: [
        {
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify({ action: 'join', reason: 'Review test results.' }),
          },
        },
      ],
    })
  })
  t.after(worker.stop)
  const app = new Hono()
  addWork(app, directory, null, worker)
  const read = async () =>
    workDetail.parse(await (await app.request('/api/work/1')).json()).agents[0]!
  const request = (latest: number) =>
    store.saveParticipation(
      { commandId: randomUUID(), action: 'review', id: 1, version: 1, agentId: 'qa', latest },
      worker.models,
    )
  const before = await read()
  assert.equal(before.model, model)
  assert.equal(before.history[0]?.model, 'previous-model')
  assert.equal(calls.length, 0)
  request(first.id)
  assert.throws(() => request(first.id), /changed/)
  for (const next of [undefined, model]) {
    await worker.refresh()
    const failed = await read()
    assert.equal(failed.history[0]?.action, 'failed')
    assert.equal(failed.participation?.status, 'watching')
    reported = next
    request(failed.history[0]!.id)
  }
  await worker.refresh()
  const fresh = await read()
  assert.deepEqual(calls, [model, model, model])
  assert.equal(fresh.participation?.status, 'joined')
  assert.equal(fresh.history[0]?.model, model)
  assert.equal(fresh.history.at(-1)?.model, 'previous-model')
  assert.throws(() => request(fresh.history[0]!.id), /already reviewed/)
})

test('only recognized outcomes from linked GitHub workflows reach AI reviewers', async (t) => {
  const { directory, store } = await fixture(t)
  store.saveWork(create('shop'), { defaultModel: 'general' })
  const db = new DatabaseSync(join(directory, 'events.sqlite'))
  t.after(() => db.close())
  if (!db.prepare("SELECT 1 FROM pragma_table_info('events') WHERE name='details'").get())
    db.exec('ALTER TABLE events ADD COLUMN details TEXT')
  for (const [id, kind, action] of [
    ['ok', 'workflow', 'success'],
    ['failed', 'workflow', 'failure'],
    ['unknown', 'workflow', 'private status'],
    ['pr', 'pull_request', 'neutral'],
    ['unlinked', 'workflow', 'cancelled'],
  ] as const) {
    db.prepare(`INSERT INTO events(source,account_id,event_id,kind,channel_id,thread_id,message_id,
       sender_id,sender_kind,received_at,text,attachments,details)
       VALUES('github','local',?,?,'','','','','bot',0,'private text','[]',?)`).run(
      id,
      kind,
      JSON.stringify({ action, url: 'private URL' }),
    )
    db.prepare(`INSERT INTO work_sources(workId,source,accountId,eventId,role,linkedAt,removedAt)
      VALUES(1,'github','local',?,?,0,?)`).run(
      id,
      id === 'failed' ? 'context' : 'evidence',
      id === 'unlinked' ? 1 : null,
    )
  }
  const { context } = store.claimDecision('qa')!
  assert.deepEqual(context.workflowOutcomes, ['failure', 'success'])
  assert.doesNotMatch(JSON.stringify(context), /private/i)
})

test('switching from rules to a project team excludes former volunteers from both dashboard views', async (t) => {
  const { directory, settings, store } = await fixture(t)
  const work = create('shop')
  work.definition.title = 'Review the checkout UI'
  store.saveWork(work)
  const original = new Hono()
  addWork(original, directory, null)
  const joined = async (app: Hono) =>
    workList.parse(await (await app.request('/api/work')).json()).rows[0]?.joined
  assert.equal(await joined(original), 1)

  const worker = decisionWorker(directory, settings)
  t.after(worker.stop)
  const app = new Hono()
  addWork(app, directory, null, worker)
  assert.equal(await joined(app), 0)
  const detail = workDetail.parse(await (await app.request('/api/work/1')).json())
  assert.ok(detail.agents.every((a) => a.participation === null && a.history.length === 0))
  assert.ok((await directoryView(app)).agents.every((a) => !a.recent.length))
  store.saveParticipation(
    {
      commandId: randomUUID(),
      action: 'review',
      id: 1,
      version: 1,
      agentId: 'engineer',
      latest: null,
    },
    worker.models,
  )
  const job = store.claimDecision('engineer')!
  store.finishDecision(job, { action: 'join', reason: 'Review the checkout code.' })
  assert.equal(await joined(app), 1)
  assert.equal(await joined(original), 1)
})

test('a project transfer retires previous memberships and prevents old answers and pauses from following a role', async (t) => {
  const { directory, settings, store } = await fixture(t)
  const worker = decisionWorker(directory, settings)
  t.after(worker.stop)
  const { models } = worker
  store.saveWork(create('shop'), models)
  const code = store.claimDecision('engineer')!
  const old = store.claimDecision('qa')!
  assert.equal(store.finishDecision(code, { action: 'join', reason: 'I can review.' }), true)
  store.saveParticipation(
    { commandId: randomUUID(), action: 'pause', id: 1, version: 1, agentId: 'qa', latest: old.id },
    models,
  )
  store.saveWork(
    {
      commandId: randomUUID(),
      action: 'edit',
      definition: definition('mobile'),
      id: 1,
      version: 1,
    },
    models,
  )
  assert.equal(store.finishDecision(old, { action: 'join', reason: 'Stale' }), false)
  const fresh = store.claimDecision('qa')!
  assert.equal(fresh.key, 'qa@mobile')
  assert.equal(fresh.model, 'app-model')
  const app = new Hono()
  addWork(app, directory, null, worker)
  const detail = workDetail.parse(await (await app.request('/api/work/1')).json())
  assert.equal(workList.parse(await (await app.request('/api/work')).json()).rows[0]?.joined, 0)
  assert.deepEqual(
    detail.agents.map((a) => a.id),
    ['mobile', 'qa'],
  )
  assert.ok(detail.agents.every((a) => a.participation === null && a.history.length === 1))
  const roster = await directoryView(app)
  assert.deepEqual(
    roster.agents.filter((a) => a.recent.length).map((a) => a.id),
    ['qa', 'mobile'],
  )
  assert.deepEqual(
    roster.agents.find((a) => a.id === 'qa')?.recent.map((r) => r.action),
    ['pending'],
  )
})
