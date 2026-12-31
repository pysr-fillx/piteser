import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { InboundEvent } from '@piteser/core'
import type { AgentModel } from '@piteser/core/runner'
import { EventStore } from '../apps/bot/src/store.ts'
import { workServices } from '../apps/web/server/listen.ts'
import { messagesApi } from '../apps/web/server/app.ts'
import { cookieName, Pairing } from '../apps/web/server/pairing.ts'
import { configuredIntake, intakeWorker } from '../apps/web/server/intake-worker.ts'
import {
  changePolicy,
  collect,
  claimIntake,
  finishIntake,
} from '../apps/web/server/intake-journal.ts'
import { readJournal } from '../apps/web/server/read.ts'
import { transactJournal } from '../apps/web/server/local.ts'
import {
  intakeOptions,
  intakePage,
  intakeScope,
  type IntakeScope,
} from '../apps/web/intake-contract.ts'
import { requestDetail, requestList, workDetail } from '../apps/web/work-contract.ts'

const site = 'https://intake.test'
const slack: IntakeScope = { source: 'slack', target: 'T:A/C', kind: '*', includeText: true }
const github: IntakeScope = {
  source: 'github',
  target: 'Example/*',
  kind: 'workflow',
  includeText: false,
}
const manual: IntakeScope = { source: 'manual', target: 'local', kind: '*', includeText: true }
const timer: IntakeScope = { ...manual, source: 'timer' }
const aws: IntakeScope = {
  source: 'aws',
  target: '123456789012@*',
  kind: 'aws_session',
  includeText: false,
}

function event(text: string, changes: Partial<InboundEvent> = {}): InboundEvent {
  return {
    source: 'slack',
    accountId: 'T:A',
    eventId: randomUUID(),
    messageId: randomUUID(),
    threadId: 'slack-thread',
    channelId: 'C',
    senderId: 'user',
    senderKind: 'human',
    kind: 'mention',
    text,
    occurredAt: Date.now(),
    attachments: [],
    ...changes,
  }
}
function workflow(attempt = 1) {
  return event('Sensitive workflow name', {
    source: 'github',
    accountId: 'github.com',
    channelId: 'example/store',
    threadId: 'workflow:44',
    messageId: '44',
    kind: 'workflow',
    github: { action: 'failure', attempt },
  })
}
const definition = {
  project: 'Store',
  title: 'Checkout deployment',
  objective: 'Verify the deployment',
  priority: 'normal' as const,
  acceptanceCriteria: ['Test checkout'],
}
const createWork = () => ({
  action: 'create' as const,
  commandId: randomUUID(),
  request: 'Hidden request',
  definition,
})
const propose = {
  action: 'propose',
  description: 'Check this launch',
  reason: 'An explicit request.',
}
const link = { action: 'link', reason: 'Matching workflow failure.', workId: 1, role: 'evidence' }
const respond = (answer: unknown) => ({ answer: JSON.stringify(answer) })
async function fixture(t: TestContext, model: AgentModel) {
  const dir = await mkdtemp(join(tmpdir(), 'intake-test-'))
  const store = new EventStore(dir)
  const pairing = new Pairing({ origin: site, file: join(dir, 'pairing.sqlite') })
  const worker = intakeWorker(dir, 'intake-test', model)
  let reviews = 0
  const app = messagesApi(dir, null, undefined, undefined, pairing, undefined, {
    intake: worker,
    models: {},
    refresh: () => {
      reviews++
    },
  })
  const headers = {
    origin: site,
    'x-forwarded-proto': 'https',
    'x-piteser': 'messages',
    'content-type': 'application/json',
    cookie: cookieName + '=' + pairing.pair(pairing.issue()),
  }
  t.after(async () => {
    worker.stop()
    store.close()
    pairing.close()
    await rm(dir, { recursive: true, force: true })
  })
  const get = async (path: string) => {
    const r = await app.request(site + '/api/' + path, { headers })
    assert.equal(r.status, 200, path)
    return r.json()
  }
  const post = async (value: unknown, status = 204, path = 'intake') => {
    const r = await app.request(site + '/api/' + path, {
      headers,
      method: 'POST',
      body: JSON.stringify(value),
    })
    assert.equal(r.status, status, await r.text())
  }
  const page = async (filter = 'all') => intakePage.parse(await get('intake?filter=' + filter))
  const enable = async (scopes: IntakeScope[], hourlyLimit = 20) => {
    await post({
      action: 'add',
      policy: { project: 'Store', instructions: 'Focus on checkout.', hourlyLimit, scopes },
    })
    await post({ action: 'enable', id: 1, version: 1 })
  }
  return { dir, store, app, headers, get, post, enable, page, worker, reviews: () => reviews }
}

test('intake is opt-in, paired, scoped and forward-only, with no Work feedback loops', async (t) => {
  assert.equal(intakeScope.safeParse({ ...manual, source: 'notion' }).success, false)
  const prompts: string[] = []
  const f = await fixture(t, async ({ prompt, tools }) => {
    assert.deepEqual(tools, [])
    prompts.push(prompt)
    return respond({ action: 'ignore', reason: 'No action.' })
  })
  const { app, headers, store, worker, post, page } = f
  assert.equal(
    (await app.request(site + '/api/intake', { headers: { ...headers, cookie: '' } })).status,
    401,
  )
  assert.equal(
    (
      await app.request(site + '/api/intake', {
        headers: { ...headers, origin: 'https://other.test' },
      })
    ).status,
    403,
  )
  const local = messagesApi(f.dir)
  const localHeaders = { ...headers, origin: 'http://localhost' }
  assert.equal(
    (
      await local.request('http://localhost/api/intake', {
        headers: localHeaders,
        method: 'POST',
        body: '{}',
      })
    ).status,
    403,
  )
  store.append(event('historical'))
  await f.enable([slack, manual, timer, aws, github])
  store.saveWork(createWork())
  store.saveRequest({ action: 'create', commandId: randomUUID(), description: 'internal' })
  store.personalWork({ key: 'opaque', reason: 'manual', create: true })
  store.append(event('late backfill', { occurredAt: 1 }))
  store.append(event('other channel', { channelId: 'D' }))
  store.append(event('bot', { senderKind: 'bot' }))
  store.append(event('other repo', { ...workflow(), channelId: 'wrong/store' }))
  const entry = { source: 'manual', id: randomUUID(), text: 'local-only' }
  await local.request('http://localhost/api/events', {
    headers: localHeaders,
    method: 'POST',
    body: JSON.stringify(entry),
  })
  const msg = event('Real request', {
    raw: { payload: 'private-raw' },
    attachments: [{ ref: 'file-secret' }],
  })
  store.append(msg)
  store.append(msg)
  await post({ ...entry, id: randomUUID(), text: 'Manual note' }, 204, 'events')
  store.schedule('legacy', 'legacy timer', 0)
  store.schedule('paired', 'timer note', 0, true)
  store.fireDueTimers()
  store.append(workflow())
  store.append(
    event('AWS text', {
      source: 'aws',
      channelId: 'ap-south-1',
      accountId: '123456789012',
      kind: 'aws_session',
      aws: { action: 'StartSession', service: 'ssm.amazonaws.com', resources: ['hidden-target'] },
    }),
  )
  await worker.refresh()
  const all = await page()
  assert.equal(all.rows.length, 5)
  const options = intakeOptions.parse(await f.get('intake/options'))
  assert.ok(options.projects.includes('Store'))
  assert.ok(!options.targets.some((r) => r.target === 'personal/private'))
  assert.equal((await page('review')).rows.length, 0)
  const sent = prompts.join('\n')
  for (const value of [
    'Real request',
    'Manual note',
    'timer note',
    'StartSession',
    'failure',
    'Checkout deployment',
  ])
    assert.ok(sent.includes(value), value)
  for (const value of [
    'private-raw',
    'file-secret',
    'historical',
    'legacy timer',
    'late backfill',
    'local-only',
    'internal',
    'private source',
    'Hidden request',
    'Sensitive workflow name',
    'AWS text',
    'hidden-target',
  ])
    assert.ok(!sent.includes(value), value)
  await post(
    {
      action: 'add',
      policy: {
        project: 'Other',
        instructions: 'x',
        hourlyLimit: 1,
        scopes: [{ ...slack, source: 'telegram', target: 'personal/private' }],
      },
    },
    400,
  )
  const standalone = intakePage.parse(
    await (
      await local.request('http://localhost/api/intake?filter=all', { headers: localHeaders })
    ).json(),
  )
  assert.equal(standalone.rows.length, 0)
  await post({ action: 'enable', id: 1, version: 1 }, 409)
})

test('conversation updates can change a watch to a single proposed Request, surviving replay and restart', async (t) => {
  const prompts: string[] = []
  const f = await fixture(t, async ({ prompt }) => {
    prompts.push(prompt)
    return respond(
      prompts.length === 1 ? { action: 'watch', reason: 'Waiting for an ask.' } : propose,
    )
  })
  await f.enable([slack])
  f.store.append(event('Hi'))
  await f.worker.refresh()
  const ask = event('Can you check?')
  f.store.append(ask)
  f.store.append(event('Please report back.'))
  await Promise.all([f.worker.refresh(), f.worker.refresh()])
  const restart = intakeWorker(f.dir, 'intake-test', async () => {
    throw new Error('unexpected replay')
  })
  await restart.refresh()
  restart.stop()
  const { rows } = await f.page()
  assert.deepEqual(
    rows.map((r) => r.action),
    ['propose', 'propose', 'watch'],
  )
  assert.deepEqual(
    rows.map((r) => r.requestId),
    [1, 1, null],
  )
  assert.deepEqual(rows[0]!.related, [1, 2])
  assert.match(prompts[1]!, /Waiting|watch/)
  assert.match(prompts[2]!, /"status":"proposed"/)
  const requests = requestList.parse(await f.get('requests'))
  assert.equal(requests.rows.length, 1)
  assert.equal(requests.rows[0]?.eventRef.eventId, ask.eventId)
  assert.equal(requests.rows[0]?.workId, null)
  assert.equal(requests.rows[0]?.status, 'proposed')
  assert.equal(f.reviews(), 0)
  assert.equal(
    readJournal(f.dir, (db) => db.prepare('SELECT count(*) AS n FROM work').get()!.n),
    0,
  )
  await f.post({ action: 'dismiss', id: 3 })
  await f.post({ action: 'dismiss', id: 3 }, 409)
  assert.equal((await f.page('review')).rows.length, 1)
  assert.equal((await f.page()).rows[0]!.feedback, 'dismiss')
  assert.equal(((await f.get('intake/3/events')) as unknown[]).length, 3)
})

test('only explicit review links evidence to the current Work revision and wakes participation', async (t) => {
  const calls: string[] = []
  const f = await fixture(t, async ({ prompt }) => {
    calls.push(prompt)
    return respond(link)
  })
  const { store, post, worker } = f
  store.saveWork(createWork())
  store.saveWork({
    ...createWork(),
    definition: { ...definition, project: 'Other', title: 'Unrelated team' },
  })
  await f.enable([github])
  store.append(workflow())
  await worker.refresh()
  assert.doesNotMatch(calls[0]!, /Unrelated team/)
  assert.match(calls[0]!, /Checkout deployment/)
  const work = async () => workDetail.parse(await f.get('work/1'))
  assert.equal((await work()).item.version, 1)
  assert.equal(f.reviews(), 0)
  assert.equal((await f.page()).rows[0]!.canLink, true)
  await post({ action: 'apply', id: 1 })
  assert.equal(f.reviews(), 1)
  assert.equal((await work()).item.version, 2)
  assert.ok(
    (await work()).sources.some(
      (s) => s.role === 'evidence' && s.event.github?.action === 'failure',
    ),
  )
  await post({ action: 'apply', id: 1 }, 409)
  store.append(workflow(2))
  await worker.refresh()
  store.saveWork({ action: 'edit', id: 1, version: 2, commandId: randomUUID(), definition })
  await post({ action: 'apply', id: 2 }, 409)
  assert.equal((await f.page()).rows[0]!.canLink, false)
  assert.equal((await work()).item.version, 3)
})

test('model cannot choose out-of-project work, invent a command or accept a request', async (t) => {
  const replies = [
    { ...link, workId: 2 },
    { ...propose, status: 'accepted' },
    { action: 'run', reason: 'Start immediately' },
    { action: 'notify', reason: 'Please check this.' },
  ]
  const f = await fixture(t, async () => respond(replies.shift()))
  f.store.saveWork(createWork())
  f.store.saveWork({ ...createWork(), definition: { ...definition, project: 'Other' } })
  await f.enable([github])
  for (let i = 1; i <= 3; i++) f.store.append(workflow(i))
  await f.worker.refresh()
  assert.equal((await f.page('failed')).rows.length, 3)
  await f.post({ action: 'retry', id: 1 })
  await f.worker.refresh()
  assert.equal((await f.page('notify')).rows.length, 1)
  assert.equal(f.reviews(), 0)
  assert.equal(requestList.parse(await f.get('requests')).rows.length, 2)
  await f.post({ action: 'promote', id: 2, description: 'Review the failing deployment.' })
  await f.post({ action: 'promote', id: 2, description: 'Review twice' }, 409)
  assert.equal((await f.page()).rows[1]!.feedback, 'promote')
  assert.equal(requestList.parse(await f.get('requests')).counts.proposed, 1)
  assert.equal(f.reviews(), 0)
})

test('pause and edit retire in-flight decisions, preserve history and skip paused traffic', async (t) => {
  const pause = Promise.withResolvers<void>()
  const f = await fixture(t, async () => {
    await pause.promise
    return respond(propose)
  })
  await f.enable([slack])
  f.store.append(event('First'))
  const processing = f.worker.refresh()
  await f.post({ action: 'pause', id: 1, version: 2 })
  pause.resolve()
  await processing
  assert.equal((await f.page()).rows[0]!.action, 'cancelled')
  f.store.append(event('During pause'))
  const policy = (await f.page()).policies[0]!.policy
  await f.post({
    action: 'edit',
    id: 1,
    version: 3,
    policy: { ...policy, instructions: 'New rules' },
  })
  await f.post({ action: 'enable', id: 1, version: 3 }, 409)
  await f.post({ action: 'enable', id: 1, version: 4 })
  await f.worker.refresh()
  assert.equal((await f.page()).rows.length, 1)
  assert.equal(requestList.parse(await f.get('requests')).rows.length, 0)
  assert.equal(f.reviews(), 0)
})

test('model budget and leases survive restart, late results cannot apply twice', async (t) => {
  const f = await fixture(t, async () => respond(propose))
  await f.enable([slack], 1)
  f.store.append(event('first'))
  f.store.append(event('second'))
  const at = Date.now()
  const take = (now: number) =>
    transactJournal(f.dir, (db) => {
      collect(db, 'intake-test')
      return claimIntake(db, 'intake-test', now)
    })
  const abandoned = take(at)!
  assert.ok(abandoned)
  assert.equal(take(at + 10), undefined)
  assert.equal(take(at + 61000), undefined)
  const retried = take(at + 3600000)!
  assert.equal(retried.id, abandoned.id)
  transactJournal(f.dir, (db) => {
    finishIntake(db, abandoned, { action: 'propose', description: 'Too late', reason: 'expired' })
    finishIntake(db, retried, { action: 'escalate', reason: 'Check this now.' })
  })
  assert.equal((await f.page('pending')).rows.length, 1)
  assert.equal((await f.page('escalate')).rows.length, 1)
  assert.equal(requestList.parse(await f.get('requests')).rows.length, 0)
})

test('configured provider uses the paired model and rejects unexpected model identities', async (t) => {
  const f = await fixture(t, async () => respond(propose))
  await f.enable([slack])
  assert.equal(configuredIntake(f.dir, {}, fetch), undefined)
  const prompts: string[] = []
  const configured = configuredIntake(
    f.dir,
    {
      PITESER_WORK_AGENT_URL: 'https://model.test/v1/chat/completions',
      PITESER_INTAKE_MODEL: 'intake-test',
    },
    async (_url, init) => {
      assert.ok(typeof init?.body === 'string')
      prompts.push(init.body)
      return Response.json({
        model: prompts.length === 1 ? 'different' : 'intake-test',
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content: JSON.stringify(propose) },
          },
        ],
      })
    },
  )!
  t.after(configured.stop)
  f.store.append(event('Ask'))
  await configured.refresh()
  assert.equal((await f.page('failed')).rows.length, 1)
  assert.match(prompts[0]!, /Focus on checkout/)
  assert.doesNotMatch(prompts[0]!, /"tools":\[\{/)
  await f.post({ action: 'retry', id: 1 })
  await configured.refresh()
  assert.equal((await f.page('propose')).rows.length, 1)
})

test('pre-existing thread matches survive enablement without historical text or duplicate Requests', async (t) => {
  const prompts: string[] = []
  const f = await fixture(t, async ({ prompt }) => {
    prompts.push(prompt)
    return respond(propose)
  })
  const message = event('Earlier private wording')
  f.store.append(message)
  const origin = { source: message.source, accountId: message.accountId, eventId: message.eventId }
  f.store.saveWork({ ...createWork(), origin })
  await f.enable([slack])
  f.store.append(event('Any news?'))
  await f.worker.refresh()
  assert.doesNotMatch(prompts[0]!, /Earlier private wording|Hidden request/)
  assert.match(prompts[0]!, /"sameConversation":true/)
  assert.match(prompts[0]!, /"status":"accepted"/)
  const data = await f.page()
  assert.equal(data.rows[0]!.requestId, 1)
  assert.deepEqual(data.rows[0]!.related, [])
  assert.equal(requestList.parse(await f.get('requests')).rows.length, 1)
  assert.equal(workDetail.parse(await f.get('work/1')).item.version, 1)
  assert.equal(f.reviews(), 0)
})

test('paired service startup drains the journal without a browser and restrictive text scopes win', async (t) => {
  const f = await fixture(t, async () => respond(propose))
  await f.enable([slack, { ...slack, kind: 'mention', includeText: false }])
  const otherWriter = new EventStore(f.dir)
  try {
    otherWriter.append(event('Do not share this text'))
  } finally {
    otherWriter.close()
  }
  const prompts: string[] = []
  const services = workServices(
    f.dir,
    {
      PITESER_WORK_AGENT_URL: 'https://model.test/v1/chat/completions',
      PITESER_INTAKE_MODEL: 'intake-test',
    },
    async (_url, init) => {
      assert.ok(typeof init?.body === 'string')
      prompts.push(init.body)
      return Response.json({
        model: 'intake-test',
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content: JSON.stringify(propose) },
          },
        ],
      })
    },
  )
  t.after(services.stop)
  services.start()
  await services.intake!.refresh()
  assert.equal(prompts.length, 1)
  assert.doesNotMatch(prompts[0]!, /Do not share/)
  assert.equal((await f.page()).rows.length, 1)
  assert.equal(requestDetail.parse(await f.get('requests/1')).intakeProject, 'Store')
  assert.equal(
    readJournal(f.dir, (db) => db.prepare('SELECT count(*) AS n FROM agent_decisions').get()!.n),
    0,
  )
})

test('unconfigured hosts cannot enable intake and provider changes require a fresh activation', async (t) => {
  const prompts: string[] = []
  const f = await fixture(t, async ({ prompt }) => {
    prompts.push(prompt)
    return respond(propose)
  })
  await f.enable([slack])
  const other = intakeWorker(f.dir, 'different', async ({ prompt }) => {
    prompts.push(prompt)
    return respond(propose)
  })
  t.after(other.stop)
  f.store.append(event('Do not forward'))
  await other.refresh()
  assert.deepEqual(prompts, [])
  await f.post({ action: 'pause', id: 1, version: 2 })
  assert.throws(
    () =>
      transactJournal(f.dir, (db) =>
        changePolicy(db, { action: 'enable', id: 1, version: 3 }, null),
      ),
    /Configure the intake model/,
  )
  await f.post({ action: 'enable', id: 1, version: 3 })
  await f.worker.refresh()
  assert.deepEqual(prompts, [])
})
