import { z } from 'zod'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { messagesApi } from '../apps/web/server/app.ts'
import { Pairing, cookieName } from '../apps/web/server/pairing.ts'
import { seedOperations } from '../apps/web/server/example.ts'
import { labels, seedJournal } from '../demo/journal.ts'

async function folder(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'pit-ops-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}
const approval = z.object({ id: z.uuid(), status: z.string() })
const overview = z.object({
  events: z.array(z.object({ status: z.string() })),
  calls: z.array(z.unknown()),
  approvals: z.array(approval),
})
const origin = 'http://127.0.0.1'
const path = '/api/operations'
const headers = { 'x-piteser': 'messages', 'content-type': 'application/json', origin }
const propose = { action: 'propose', repo: 'example/staging-api', runId: 1842, attempt: 1 }

test('the demo exercises real IAM, storage, approvals and investigation with local transports', async (t) => {
  const directory = await folder(t)
  await seedJournal(directory, Date.now())
  await seedOperations(directory)
  const app = messagesApi(directory, labels)
  const post = (body: unknown) =>
    app.request(origin + path, { method: 'POST', headers, body: JSON.stringify(body) })
  const snapshot = async () =>
    overview.parse(await (await app.request(origin + path, { headers })).json())
  const state = await snapshot()
  assert.deepEqual(
    state.events.map((row: { status: string }) => row.status),
    ['completed', 'received'],
  )
  assert.equal(state.calls.length, 3)
  assert.equal((await post({ action: 'ask', actorId: 'owner', prompt: 'Why?' })).status, 400)
  const report = z
    .object({ calls: z.number(), answer: z.string() })
    .parse(await (await post({ action: 'ask', prompt: 'Why?' })).json())
  assert.equal(report.calls, 4)
  assert.match(report.answer, /port 3000/)
  const read = (name: string) => post({ action: 'read', name, input: {} })
  assert.deepEqual(await (await read('telegram_read_thread')).json(), {
    ok: false,
    error: 'denied',
  })
  assert.deepEqual(await (await read('github_retry_failed')).json(), { ok: false, error: 'denied' })
  assert.equal(
    z
      .object({ value: z.object({ messages: z.array(z.unknown()) }) })
      .parse(await (await read('slack_read_thread')).json()).value.messages.length,
    3,
  )
  assert.equal((await post({ ...propose, repo: 'other/repo' })).status, 403)
  const review = approval.parse(await (await post(propose)).json())
  assert.equal(review.status, 'pending')
  const approve = { action: 'decide', id: review.id, decision: 'approve' }
  assert.equal((await post({ ...approve, runId: 1 })).status, 400)
  assert.equal(approval.parse(await (await post(approve)).json()).status, 'submitted')
  assert.equal((await post(approve)).status, 409)
  assert.equal((await snapshot()).approvals.length, 1)
})

test('sample agents run with distinct read grants and record their own tool calls', async (t) => {
  const directory = await folder(t)
  await seedJournal(directory, Date.now())
  const app = messagesApi(directory, labels)
  const post = (body: unknown) =>
    app.request(origin + path, { method: 'POST', headers, body: JSON.stringify(body) })
  for (const profile of ['investigator', 'monitor', 'owner', 'unknown'])
    assert.equal((await post({ action: 'example', profile })).status, 400)
  assert.equal((await post({ action: 'ask', agentId: 'thread', prompt: 'Why?' })).status, 400)
  assert.equal((await post({ action: 'example', profile: 'thread', prompt: 'Other' })).status, 400)
  for (const profile of ['workflow', 'thread'])
    assert.equal((await post({ action: 'example', profile })).status, 200)
  const { calls } = z
    .object({
      calls: z.array(z.object({ agentId: z.string(), tool: z.string(), outcome: z.string() })),
    })
    .parse(await (await app.request(origin + path, { headers })).json())
  assert.deepEqual(calls, [
    { agentId: 'thread', tool: 'slack_read_thread', outcome: 'allowed' },
    { agentId: 'workflow', tool: 'github_failed_jobs', outcome: 'allowed' },
    { agentId: 'workflow', tool: 'github_runs', outcome: 'allowed' },
  ])
})

test('only a paired owner can use configured operations and every approval reloads the grants', async (t) => {
  const directory = await folder(t)
  const original = process.env
  process.env = { PITESER_TOOLS: 'on' }
  t.after(() => {
    process.env = original
  })
  const config = (retry: boolean) =>
    writeFile(
      join(directory, 'tools.json'),
      JSON.stringify({ github: { repository: propose.repo, read: { private: [] }, retry } }),
    )
  await config(true)
  const local = messagesApi(directory)
  assert.deepEqual(await (await local.request(origin + path, { headers })).json(), {
    disabled: true,
  })
  assert.equal(
    (await local.request(origin + path, { method: 'POST', headers, body: JSON.stringify(propose) }))
      .status,
    403,
  )
  const site = 'https://example.test'
  const pairing = new Pairing({ file: join(directory, 'pair.sqlite'), origin: site })
  t.after(() => pairing.close())
  const app = messagesApi(directory, null, undefined, undefined, pairing)
  const base = { ...headers, origin: site, 'x-forwarded-proto': 'https' }
  assert.equal((await app.request(site + path, { headers: base })).status, 401)
  const cookie = cookieName + '=' + pairing.pair(pairing.issue())
  const post = (body: unknown, from = site) =>
    app.request(site + path, {
      method: 'POST',
      headers: { ...base, cookie, origin: from },
      body: JSON.stringify(body),
    })
  assert.equal((await post({ action: 'example', profile: 'thread' })).status, 400)
  const configState = await app.request(site + path, { headers: { ...base, cookie } })
  const { policy } = z
    .object({
      policy: z.object({ principals: z.array(z.object({ id: z.string(), kind: z.string() })) }),
    })
    .parse(await configState.json())
  assert.deepEqual(
    policy.principals.filter((p) => p.kind === 'agent'),
    [{ id: 'investigator', kind: 'agent' }],
  )
  assert.equal((await post(propose, 'https://other.test')).status, 403)
  const { id, status } = approval.parse(await (await post(propose)).json())
  assert.equal(status, 'pending')
  await config(false)
  assert.equal((await post({ action: 'decide', id, decision: 'approve' })).status, 403)
})
