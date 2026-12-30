import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { normalize } from '@piteser/slack'
import { reference } from '@piteser/core/request'
import { EventStore } from '../apps/bot/src/store.ts'
import { messagesApi } from '../apps/web/server/app.ts'
import { requestDetail, requestList, workDetail, workList } from '../apps/web/work-contract.ts'
import { identity, message } from '../demo/fixture.ts'

const site = 'http://127.0.0.1'
const headers = { 'x-piteser': 'messages', origin: site, 'content-type': 'application/json' }
const definition = {
  title: 'Prepare findings',
  objective: 'Review results',
  priority: 'normal',
  acceptanceCriteria: ['Two sources'],
}
const create = () => ({
  action: 'create',
  description: 'Check this week’s numbers',
  expectedResponse: 'Report by Friday',
  commandId: randomUUID(),
})
const target = (id: number, version: number) => ({ commandId: randomUUID(), id, version })
async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-request-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const app = messagesApi(directory)
  const get = (path: string) => app.request(site + '/api/' + path, { headers })
  const post = (body: unknown, path = 'requests') =>
    app.request(site + '/api/' + path, { method: 'POST', headers, body: JSON.stringify(body) })
  const save = async (body: unknown, path = 'requests') => {
    const response = await post(body, path)
    assert.equal(response.status, 200)
    return response.json()
  }
  const detail = async (id: number) =>
    requestDetail.parse(await (await get('requests/' + id)).json())
  const list = async (query = '') => requestList.parse(await (await get('requests' + query)).json())
  const work = async (id: number) => workDetail.parse(await (await get('work/' + id)).json())
  const db = () => {
    const conn = new DatabaseSync(join(directory, 'events.sqlite'))
    t.after(() => conn.close())
    return conn
  }
  return { directory, get, post, save, detail, list, work, db }
}

test('a request can be proposed, corrected, declined and accepted without work', async (t) => {
  const { directory, save, post, detail, list, get } = await fixture(t)
  assert.deepEqual((await list()).rows, [])
  const manual = create()
  assert.equal((await post({ ...manual, requestedBy: 'forged' })).status, 400)
  assert.equal((await post({ ...manual, expectedResponse: ' ' })).status, 400)
  assert.deepEqual(await save(manual), { id: 1 })
  assert.deepEqual(await save(manual), { id: 1 })
  assert.equal((await post({ ...manual, description: 'different' })).status, 409)
  assert.equal(
    (
      await post(
        { commandId: manual.commandId, action: 'create', definition, request: manual.description },
        'work',
      )
    ).status,
    409,
  )
  const first = await detail(1)
  assert.equal(first.item.requestedBy, 'owner')
  assert.equal(first.item.status, 'proposed')
  assert.equal(first.item.workId, null)
  assert.equal(first.item.expectedResponse, manual.expectedResponse)
  assert.equal(first.event.eventId, manual.commandId)
  assert.equal((await list('?filter=unassigned&q=Friday')).counts.proposed, 1)
  assert.equal(
    (await post({ ...target(1, 1), action: 'transition', status: 'fulfilled' })).status,
    409,
  )
  const decline = { ...target(1, 1), action: 'transition', status: 'declined' }
  await save(decline)
  assert.equal((await post({ ...target(1, 1), action: 'edit', description: 'stale' })).status, 409)
  await save({ ...target(1, 2), action: 'transition', status: 'proposed' })
  await save({ ...target(1, 3), action: 'edit', description: 'New wording' })
  await save({ ...target(1, 4), action: 'transition', status: 'accepted' })
  await save(decline)
  const restarted = messagesApi(directory)
  const restored = requestDetail.parse(
    await (await restarted.request(site + '/api/requests/1', { headers })).json(),
  )
  assert.equal(restored.item.description, 'New wording')
  assert.equal(restored.item.expectedResponse, undefined)
  assert.equal(restored.event.text, manual.description)
  assert.equal(restored.item.createdAt, first.item.createdAt)
  assert.deepEqual(
    restored.history.map((h) => h.snapshot.status),
    ['accepted', 'proposed', 'proposed', 'declined', 'proposed'],
  )
  assert.equal(restored.history.at(-1)?.snapshot.expectedResponse, manual.expectedResponse)
  assert.equal(workList.parse(await (await get('work')).json()).counts.all, 0)
})

test('a fulfilled request moves atomically across work items and through unassignment with its identity intact', async (t) => {
  const { directory, save, detail, post, work, db, list } = await fixture(t)
  await save(create())
  await save({ ...target(1, 1), action: 'transition', status: 'accepted' })
  const promote = {
    action: 'fromRequest',
    commandId: randomUUID(),
    definition,
    requestId: 1,
    requestVersion: 2,
  }
  await save(promote, 'work')
  await save(promote, 'work')
  await save(
    { action: 'create', commandId: randomUUID(), definition, request: 'Other item' },
    'work',
  )
  assert.equal((await work(1)).requests[0]?.id, 1)
  assert.equal(
    (await post({ ...promote, commandId: randomUUID(), requestVersion: 3 }, 'work')).status,
    409,
  )
  await save({ ...target(1, 3), action: 'transition', status: 'fulfilled' })
  const before = await detail(1)
  const move = { action: 'assign', ...target(1, 4), workId: 2 }
  const conn = db()
  conn.exec(
    "CREATE TRIGGER fail_move BEFORE INSERT ON work_history WHEN new.workId=2 BEGIN SELECT RAISE(ABORT,'failed'); END",
  )
  assert.equal((await post(move)).status, 503)
  assert.deepEqual(await detail(1), before)
  assert.equal((await work(1)).history.length, 2)
  conn.exec('DROP TRIGGER fail_move')
  await save(move)
  await save(move)
  assert.equal((await work(1)).sources.length, 0)
  assert.equal((await work(1)).requests.length, 0)
  assert.deepEqual(
    (await work(2)).requests.map((r) => r.id),
    [1, 2],
  )
  assert.equal((await list('?filter=fulfilled')).rows[0]?.workId, 2)
  assert.match((await work(1)).history[0]!.note, /Moved from W-1 to W-2/)
  assert.match((await work(2)).history[0]!.note, /Moved from W-1 to W-2/)
  assert.equal((await post({ ...move, commandId: randomUUID(), workId: 1 })).status, 409)
  assert.equal((await post({ ...target(1, 5), action: 'assign', workId: 999 })).status, 404)
  await save({ ...target(1, 5), action: 'assign', workId: null })
  assert.equal((await list('?filter=unassigned')).rows[0]?.status, 'fulfilled')
  const reassignedAt = before.item.createdAt + 60000
  let time = reassignedAt
  const writer = new EventStore(directory, () => time)
  t.after(() => writer.close())
  writer.saveRequest({ ...target(1, 6), action: 'assign', workId: 1 })
  const after = await detail(1)
  assert.deepEqual({ ...after.item, updatedAt: before.item.updatedAt, version: 4 }, before.item)
  assert.deepEqual(
    after.history.map((h) => h.snapshot.version),
    [7, 6, 5, 4, 3, 2, 1],
  )
  time += 1000
  writer.saveRequest({ ...target(1, 7), action: 'edit', description: 'Updated request' })
  assert.equal((await work(1)).sources[0]?.linkedAt, reassignedAt)
  assert.equal((await work(1)).history[1]?.detail, before.item.description)
  assert.equal(conn.prepare('SELECT count(*) AS n FROM events').get()?.n, 2)
})

test('one receipt supports several requests for one outcome beside an explicit evidence link', async (t) => {
  const { directory, save, work, detail, list, get } = await fixture(t)
  const slack = normalize(
    message({ text: 'Please check and report.' }, { private: 'raw-secret' }),
    identity,
  )
  assert.ok(typeof slack === 'object')
  const store = new EventStore(directory)
  try {
    store.append(slack)
    store.append({ ...slack, accountId: 'TSECOND:ASECOND', senderId: 'UOTHER' })
  } finally {
    store.close()
  }
  const origin = reference(slack)
  await save(
    { action: 'create', commandId: randomUUID(), origin, definition, request: 'Check' },
    'work',
  )
  await save({ ...create(), origin })
  await save({ ...target(2, 1), action: 'assign', workId: 1 })
  await save({ ...target(1, 2), action: 'link', origin, link: { role: 'evidence' } }, 'work')
  const a = await work(1)
  assert.equal(a.sources.length, 1)
  assert.equal(a.sources[0]?.role, 'evidence')
  assert.equal(a.requests.length, 2)
  assert.equal(a.requests[1]?.requestedBy, slack.senderId)
  assert.equal((await list('?event=1')).rows.length, 2)
  assert.equal((await list('?event=2')).rows.length, 0)
  assert.doesNotMatch(await (await get('requests/2')).text(), /raw-secret|authorizations|"raw"/)
  await save({ ...target(1, 3), action: 'unlink', linkId: a.sources[0]!.id }, 'work')
  await save({ ...target(1, 1), action: 'assign', workId: null })
  assert.equal((await detail(2)).item.version, 2)
  assert.equal((await work(1)).requests.length, 1)
  assert.equal((await work(1)).sources[0]!.role, 'request')
  assert.equal(workList.parse(await (await get('work?event=1')).json()).rows[0]?.requests, 1)
})

test('v1 upgrades preserve historical status changes and previously unlinked requests', async (t) => {
  const { directory, db } = await fixture(t)
  const store = new EventStore(directory)
  try {
    store.appendLocal('manual', 'first', 'Legacy receipt')
  } finally {
    store.close()
  }
  const conn = db()
  conn.exec(`
    CREATE TABLE work(id INTEGER PRIMARY KEY, version INTEGER,createdAt INTEGER,updatedAt INTEGER,definition TEXT,state TEXT);
    CREATE TABLE work_sources(id INTEGER PRIMARY KEY,workId INTEGER,source TEXT,accountId TEXT,eventId TEXT,role TEXT,linkedAt INTEGER,removedAt INTEGER);
    CREATE TABLE work_requests(id INTEGER PRIMARY KEY,linkId INTEGER NOT NULL UNIQUE REFERENCES work_sources(id),description TEXT,status TEXT,updatedAt INTEGER);
    CREATE TABLE work_history(workId INTEGER,version INTEGER,at INTEGER,commandId TEXT UNIQUE,command TEXT,note TEXT,PRIMARY KEY(workId,version));
    INSERT INTO work VALUES(4,3,100,300,'${JSON.stringify(definition)}','{"status":"open"}');
    INSERT INTO work_sources VALUES(1,4,'manual','local','first','request',100,300),(2,4,'manual','local','first','request',400,NULL);
    INSERT INTO work_requests VALUES(15,1,'Original','fulfilled',200),(19,2,'Follow up','accepted',400);
    INSERT INTO work_history VALUES(4,2,200,'old','{"action":"request","requestId":15,"status":"fulfilled"}','Marked fulfilled');
  `)
  const upgraded = messagesApi(directory)
  const read = async (id: number) =>
    requestDetail.parse(
      await (await upgraded.request(site + '/api/requests/' + id, { headers })).json(),
    )
  const prior = await read(15)
  assert.equal(prior.item.workId, null)
  assert.equal(prior.item.requestedBy, 'owner')
  assert.deepEqual(
    prior.history.map((h) => [h.snapshot.status, h.snapshot.updatedAt]),
    [
      ['fulfilled', 300],
      ['fulfilled', 200],
      ['accepted', 100],
    ],
  )
  assert.equal((await read(19)).item.workId, 4)
  assert.equal(
    workDetail.parse(await (await upgraded.request(site + '/api/work/4', { headers })).json())
      .sources.length,
    1,
  )
  const again = new EventStore(directory)
  try {
    assert.equal(again.saveRequest({ ...create(), action: 'create' }), 20)
  } finally {
    again.close()
  }
  assert.deepEqual(await read(15), prior)
  const edit = await upgraded.request(site + '/api/requests', {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...target(15, 3), action: 'edit', description: 'Corrected' }),
  })
  assert.equal(edit.status, 200)
  const result = workDetail.parse(
    await (await upgraded.request(site + '/api/work/4', { headers })).json(),
  )
  assert.equal(result.history[0]?.detail, 'Original')
})

test('filters count only matching requests, and paging breaks timestamp ties by ID', async (t) => {
  const { directory, list, get, post } = await fixture(t)
  const store = new EventStore(directory, () => 100)
  try {
    for (let i = 1; i <= 41; i++) store.saveRequest({ ...create(), action: 'create' })
    store.saveRequest({ ...target(41, 1), action: 'transition', status: 'withdrawn' })
  } finally {
    store.close()
  }
  const first = await list('?filter=unassigned&q=friday')
  assert.equal(first.counts.proposed, 40)
  assert.equal(first.counts.withdrawn, 1)
  assert.equal(first.rows.length, 40)
  assert.equal(first.rows[0]?.id, 41)
  assert.equal(first.next, 40)
  const last = await list('?filter=unassigned&q=friday&offset=40')
  assert.deepEqual(
    last.rows.map((r) => r.id),
    [1],
  )
  assert.equal(last.next, null)
  assert.equal((await list('?q=r-25')).rows[0]?.id, 25)
  assert.equal((await get('requests?filter=waiting')).status, 400)
  assert.equal((await get('requests/42')).status, 404)
  assert.equal(
    (
      await post({
        ...create(),
        origin: { source: 'manual', accountId: 'local', eventId: 'missing' },
      })
    ).status,
    404,
  )
  assert.equal((await list()).counts.all, 41)
})
