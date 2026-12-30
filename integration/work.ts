import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { normalize } from '@piteser/slack'
import { reference, type WorkDefinition } from '@piteser/core/work'
import { EventStore } from '../apps/bot/src/store.ts'
import { messagesApi } from '../apps/web/server/app.ts'
import { Pairing, cookieName } from '../apps/web/server/pairing.ts'
import { hasTable, readJournal } from '../apps/web/server/read.ts'
import { workDetail, workList } from '../apps/web/work-contract.ts'
import { identity, message } from '../demo/fixture.ts'

const definition: WorkDefinition = {
  title: 'Review the pilot',
  priority: 'high',
  objective: 'Check the rollout on both platforms.',
  acceptanceCriteria: ['Compare the weekly totals.', 'Check the mobile build.'],
  period: { from: '2026-12-01', to: '2026-12-07' },
}
const create = () => ({
  commandId: randomUUID(),
  action: 'create' as const,
  definition,
  request: 'Check last week’s rollout.',
})
const origin = 'http://127.0.0.1'
const url = origin + '/api/work'
const headers = { origin, 'content-type': 'application/json', 'x-piteser': 'messages' }
async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-work-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const app = messagesApi(directory)
  const post = (body: unknown) =>
    app.request(url, { method: 'POST', headers, body: JSON.stringify(body) })
  async function commit(body: unknown) {
    const response = await post(body)
    assert.equal(response.status, 200)
    return response.json()
  }
  const get = (tail: string) => app.request(url + tail, { headers })
  const list = async (query = '') => workList.parse(await (await get(query)).json())
  const detail = async (id: number) => workDetail.parse(await (await get('/' + id)).json())
  return { directory, app, post, commit, get, list, detail }
}

test('ingestion stays passive and one original delivery can support distinct outcomes', async (t) => {
  const { directory, list, detail, commit, get, post } = await fixture(t)
  assert.deepEqual((await list()).rows, [])
  assert.equal(existsSync(join(directory, 'events.sqlite')), false)
  const slack = normalize(
    message({ text: 'Review the pilot and prepare a report.' }, { privateNote: 'raw-only-field' }),
    identity,
  )
  assert.ok(typeof slack === 'object')
  const other = { ...slack, accountId: 'TSECOND:ASECOND', text: 'Separate installation' }
  const store = new EventStore(directory)
  try {
    assert.equal(store.append(slack), 'stored')
    assert.equal(store.append(other), 'stored')
    assert.equal(store.append(slack), 'duplicate')
  } finally {
    store.close()
  }
  assert.equal((await list()).counts.all, 0)
  assert.equal(
    readJournal(directory, (db) => hasTable(db, 'work')),
    false,
  )
  const first = { ...create(), origin: reference(slack) }
  assert.equal(
    (await post({ ...first, origin: { ...first.origin, accountId: 'other' } })).status,
    404,
  )
  assert.deepEqual(await commit(first), { id: 1 })
  assert.deepEqual(await commit(first), { id: 1 })
  assert.equal((await post({ ...first, request: 'Another request' })).status, 409)
  assert.deepEqual(
    await commit({
      ...create(),
      origin: first.origin,
      definition: { ...definition, title: 'Prepare a report' },
    }),
    { id: 2 },
  )
  const original = (await detail(1)).sources[0]!.event
  assert.equal(original.text, slack.text)
  assert.doesNotMatch(await (await get('/1')).text(), /raw-only-field|"raw"|authorizations/)
  assert.equal((await list('?event=' + original.seq)).counts.all, 2)
  assert.equal((await list('?event=2')).counts.all, 0)
  const add = {
    action: 'link',
    commandId: randomUUID(),
    version: 1,
    id: 1,
    link: { role: 'context' },
    origin: reference(other),
  }
  await commit(add)
  assert.equal((await post({ ...add, commandId: randomUUID(), version: 2 })).status, 409)
  const links = (await detail(1)).sources
  assert.deepEqual(
    links.map((s) => s.event.text),
    [slack.text, other.text],
  )
  assert.equal(links[1]!.role, 'context')
  assert.equal((await detail(1)).requests.length, 1)
  assert.equal((await list('?event=2')).counts.all, 1)
  assert.equal(
    (
      await post({
        action: 'unlink',
        commandId: randomUUID(),
        version: 1,
        id: 2,
        linkId: links[1]!.id,
      })
    ).status,
    404,
  )
  await commit({
    action: 'unlink',
    commandId: randomUUID(),
    version: 2,
    id: 1,
    linkId: links[1]!.id,
  })
  assert.equal((await list('?event=2')).counts.all, 0)
  assert.equal((await detail(1)).history.length, 3)
  assert.equal(
    readJournal(directory, (db) => db.prepare('SELECT count(*) AS n FROM events').get()?.n),
    2,
  )
})

test('requests survive completion independently and replay or stale edits cannot change the result', async (t) => {
  const { directory, post, commit, detail, list } = await fixture(t)
  const manual = create()
  await commit(manual)
  await commit(manual)
  const a = (await detail(1)).sources[0]!
  assert.equal(a.event.source, 'manual')
  assert.equal(a.event.eventId, manual.commandId)
  assert.equal(a.event.text, manual.request)
  const store = new EventStore(directory)
  try {
    store.appendLocal('timer', 'weekly', 'Check with the launch team.')
    store.appendLocal('manual', 'notes', 'Walkthrough notes.')
  } finally {
    store.close()
  }
  const target = (version: number) => ({ id: 1, commandId: randomUUID(), version })
  const link = {
    action: 'link',
    origin: { source: 'timer', accountId: 'local', eventId: 'weekly' },
    link: { role: 'request', description: 'Notify the coordinator' },
  }
  await commit({ ...target(1), ...link })
  await commit({
    ...target(2),
    action: 'link',
    origin: { source: 'manual', accountId: 'local', eventId: 'notes' },
    link: { role: 'evidence' },
  })
  const [first, second] = (await detail(1)).requests
  assert.equal((await list('?q=coordinator')).rows[0]!.requests, 2)
  const state = {
    status: 'completed',
    summary: 'Reviewed both builds.',
    evidence: 'Walkthrough notes signed off.',
  }
  const finish = { ...target(3), action: 'transition', state }
  assert.equal((await post({ ...finish, state: { ...state, evidence: ' ' } })).status, 400)
  await commit(finish)
  assert.equal((await list('?filter=followup')).rows[0]!.pending, 2)
  assert.equal(
    (
      await post({
        ...target(3),
        action: 'transition',
        state: { status: 'waiting', reason: 'stale' },
      })
    ).status,
    409,
  )
  assert.equal((await post({ ...target(4), action: 'edit', definition })).status, 409)
  assert.equal(
    (await post({ ...target(4), action: 'transition', state: { status: 'active' } })).status,
    409,
  )
  await commit({ ...target(4), action: 'request', requestId: first!.id, status: 'fulfilled' })
  await commit(finish)
  assert.equal((await list('?filter=followup')).rows[0]!.pending, 1)
  await commit({ ...target(5), action: 'request', requestId: second!.id, status: 'withdrawn' })
  assert.equal((await list('?filter=followup')).rows.length, 0)
  assert.deepEqual((await detail(1)).item.state, state)
  await commit({ ...target(6), action: 'transition', state: { status: 'open' } })
  await commit({
    ...target(7),
    action: 'edit',
    definition: { ...definition, title: 'Repeat the pilot' },
  })
  const reopened = await detail(1)
  assert.deepEqual(
    reopened.history.map((h) => h.version),
    [8, 7, 6, 5, 4, 3, 2, 1],
  )
  assert.equal(reopened.history.find((h) => h.version === 4)?.evidence, state.evidence)
  assert.deepEqual(
    reopened.requests.map((r) => r.status),
    ['fulfilled', 'withdrawn'],
  )
  assert.equal(reopened.item.definition.title, 'Repeat the pilot')
  assert.equal(reopened.sources[0]!.event.text, manual.request)
  await commit({
    ...target(8),
    action: 'transition',
    state: { status: 'waiting', reason: 'Missing notes' },
  })
  await commit({
    ...target(9),
    action: 'transition',
    state: { status: 'cancelled', reason: 'Superseded' },
  })
  assert.equal((await list('?filter=cancelled')).counts.cancelled, 1)
})

test('the journal write, request and work revision roll back together on failed saves', async (t) => {
  const { directory, post, commit, detail } = await fixture(t)
  await commit(create())
  const db = new DatabaseSync(join(directory, 'events.sqlite'))
  try {
    db.exec(
      "CREATE TRIGGER fail_history BEFORE INSERT ON work_history BEGIN SELECT RAISE(ABORT,'failed'); END",
    )
    const next = create()
    assert.equal((await post(next)).status, 503)
    assert.equal(
      (
        await post({
          id: 1,
          version: 1,
          commandId: randomUUID(),
          action: 'transition',
          state: { status: 'active' },
        })
      ).status,
      503,
    )
    assert.equal((await detail(1)).item.state.status, 'open')
    for (const table of ['events', 'work', 'work_requests', 'request_history', 'work_history']) {
      assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get()?.n, 1)
    }
    assert.equal(db.prepare('SELECT count(*) AS n FROM work_sources').get()?.n, 0)
    db.exec('DROP TRIGGER fail_history')
    assert.deepEqual(await commit(next), { id: 2 })
  } finally {
    db.close()
  }
})

test('work validates input, searches values and pages consistently when timestamps tie', async (t) => {
  const { directory, get, post, list } = await fixture(t)
  assert.equal((await get('?filter=nope')).status, 400)
  assert.equal((await get('/1')).status, 404)
  for (const change of [
    { period: { from: '2026-12-05', to: '2026-12-04' } },
    { acceptanceCriteria: [] },
    { title: ' ' },
  ])
    assert.equal(
      (await post({ ...create(), definition: { ...definition, ...change } })).status,
      400,
    )
  assert.equal((await post({ ...create(), actorId: 'agent' })).status, 400)
  const store = new EventStore(directory, () => 123456)
  try {
    for (let i = 1; i <= 41; i++) store.saveWork(create())
  } finally {
    store.close()
  }
  const first = await list('?q=Mobile')
  assert.equal(first.counts.open, 41)
  assert.equal(first.rows.length, 40)
  assert.equal(first.next, 40)
  const end = await list('?q=Mobile&offset=' + first.next)
  assert.equal(end.rows[0]!.id, 1)
  assert.equal(end.next, null)
  assert.equal((await list('?q=title')).counts.all, 0)
  assert.equal((await list('?q=w-13')).rows[0]!.id, 13)
})

test('work and request reads and writes require the same paired device and origin as ingestion', async (t) => {
  const { directory, app } = await fixture(t)
  assert.equal((await app.request(url)).status, 403)
  const site = 'https://example.test'
  const pairing = new Pairing({ origin: site, file: join(directory, 'pair.sqlite') })
  t.after(() => pairing.close())
  const paired = messagesApi(directory, null, undefined, undefined, pairing)
  const base = { ...headers, origin: site, 'x-forwarded-proto': 'https' }
  const cookie = cookieName + '=' + pairing.pair(pairing.issue())
  for (const path of ['work', 'requests']) {
    const body =
      path === 'work'
        ? create()
        : { commandId: randomUUID(), action: 'create', description: 'Review findings' }
    const write = { method: 'POST', body: JSON.stringify(body) }
    const resource = site + '/api/' + path
    assert.equal((await paired.request(resource, { headers: base })).status, 401)
    assert.equal((await paired.request(resource, { ...write, headers: base })).status, 401)
    assert.equal(
      (
        await paired.request(resource, {
          ...write,
          headers: { ...base, cookie, origin: 'https://other.test' },
        })
      ).status,
      403,
    )
    assert.equal(
      (await paired.request(resource, { ...write, headers: { ...base, cookie } })).status,
      200,
    )
    assert.equal((await paired.request(resource + '/1', { headers: base })).status, 401)
  }
})
