import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createIngestor } from '@piteser/core'
import { createNotionConnector } from '@piteser/notion'
import { EventStore } from '../../apps/bot/src/store.ts'
import { snapshot } from '../../apps/web/contract.ts'
import { messagesApi } from '../../apps/web/server/app.ts'
import { scenario } from '../harness.ts'

const uuid = (n: number) => '018d6331-074f-46c7-be05-' + String(n).padStart(12, '0')
const account = uuid(1)
const pageId = uuid(2)
const database = uuid(3)
const source = uuid(4)
const rowId = uuid(5)
const nested = uuid(6)
const other = uuid(7)
const token = 'ntn_never-export'
const rich = (plain_text: string) => [{ plain_text, href: 'never-export' }]
const list = (results: unknown[], next_cursor: string | null = null) => ({
  object: 'list',
  results,
  has_more: next_cursor !== null,
  next_cursor,
})
const block = (type: string, value: object, children = false) => ({
  object: 'block',
  type,
  [type]: value,
  id: children ? nested : uuid(8),
  has_children: children,
  in_trash: false,
})

export default scenario('notion', async (sim) => {
  const app = messagesApi(sim.directory)
  const headers = { 'x-piteser': 'messages' }
  const url = 'http://127.0.0.1:4173/api/'
  async function read(path = 'notion') {
    const response = await app.request(url + path, { headers })
    assert.equal(response.status, 200)
    const payload = await response.json()
    assert.doesNotMatch(JSON.stringify(payload), /never-export|authorization|"raw"/)
    const result = snapshot.parse(payload)
    sim.step(path, result)
    return result
  }
  const start = sim.now()
  const time = (offset: number) => new Date(start + offset).toISOString()
  let stage: 'first' | 'changed' | 'failed' | 'restricted' | 'restart' | 'limited' | 'hanging' =
    'first'
  const parent = { type: 'data_source_id', database_id: database, data_source_id: source }
  function page(id: string) {
    const single = id === pageId
    return {
      object: 'page',
      id,
      in_trash: false,
      parent: single ? { type: 'workspace', workspace: true } : parent,
      last_edited_time: single ? time(0) : time(stage === 'first' ? -4_000_000 : -300_000),
      last_edited_by: { id: uuid(9), name: 'Nora', email: 'never-export' },
      url: 'never-export',
      properties: {
        Name: { type: 'title', title: rich(single ? 'Handbook' : 'New search') },
        ...(single
          ? {}
          : {
              Status: { type: 'status', status: { name: stage === 'first' ? 'Draft' : 'Ready' } },
              Due: { type: 'date', date: { start: '2026-12-31', end: null } },
              Files: { type: 'files', files: [{ url: 'never-export' }] },
              Points: { type: 'number', number: 0 },
            }),
      },
    }
  }
  const reports: string[] = []
  const calls: string[] = []
  const since: (string | undefined)[] = []
  let aborted = false
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new URL(input instanceof Request ? input.url : input)
    const path = request.pathname.slice(4)
    calls.push(path)
    sim.step('request', [path, request.search, init?.body])
    assert.equal(request.origin, 'https://api.notion.com')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.method, path.endsWith('/query') ? 'POST' : 'GET')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + token)
    assert.equal(new Headers(init.headers).get('notion-version'), '2026-12-01')
    switch (path) {
      case 'users/me':
        return Response.json({ object: 'user', id: account, type: 'bot' })
      case 'pages/' + pageId:
        if (stage === 'failed') return new Response('never-export', { status: 403 })
        if (stage === 'limited')
          return new Response('never-export', { status: 429, headers: { 'retry-after': '600' } })
        return Response.json(page(pageId))
      case 'blocks/' + pageId + '/children':
        if (request.searchParams.has('start_cursor')) {
          assert.equal(request.searchParams.get('start_cursor'), 'a+/=')
          return Response.json(
            list([
              block('to_do', { rich_text: rich('Ship'), checked: true }),
              block('file', { file: { url: 'never-export' } }),
              block('child_page', { title: 'never-export' }, true),
              block('synced_block', { synced_from: { block_id: other } }, true),
            ]),
          )
        }
        return Response.json(
          list([block('toggle', { rich_text: rich('Checklist') }, true)], 'a+/='),
        )
      case 'blocks/' + nested + '/children':
        return Response.json(
          list([
            block('paragraph', { rich_text: rich(stage === 'first' ? 'Original' : 'Edited') }),
          ]),
        )
      case 'databases/' + database:
        return Response.json({
          object: 'database',
          id: database,
          title: rich('Roadmap'),
          in_trash: false,
          data_sources: [
            { id: source, name: 'Features' },
            { id: other, name: 'Bugs' },
          ],
        })
      case 'data_sources/' + other + '/query':
        if (stage === 'hanging') {
          return new Promise((_, reject) => {
            init.signal?.addEventListener('abort', () => {
              aborted = true
              reject(new Error('never-export'))
            })
          })
        }
        return Response.json(list([]))
      case 'data_sources/' + source + '/query': {
        if (typeof init.body !== 'string') throw new Error('Expected a JSON query')
        const query = JSON.parse(init.body)
        assert.equal(query.result_type, 'page')
        if (query.start_cursor) {
          assert.equal(query.start_cursor, 'opaque')
          if (stage === 'changed') return new Response('never-export', { status: 502 })
          return Response.json(list([page(rowId)]))
        }
        since.push(query.filter?.last_edited_time.on_or_after)
        return Response.json(
          list(
            [
              { ...page(uuid(10)), in_trash: true },
              { ...page(uuid(11)), parent: { ...parent, database_id: other } },
              { ...page(uuid(12)), is_archived: true },
              ...(stage === 'restricted' ? [page(uuid(13)), page(uuid(14))] : []),
            ],
            'opaque',
          ),
        )
      }
      case 'pages/' + uuid(13):
        return new Response('never-export', { status: 404 })
      case 'pages/' + uuid(14):
        return Response.json({ ...page(uuid(14)), parent: { type: 'workspace' } })
      case 'pages/' + rowId:
        return Response.json(page(rowId))
      case 'blocks/' + rowId + '/children':
        return Response.json(list([block('paragraph', { rich_text: rich('Ranking guide') })]))
      default:
        throw new Error('Unexpected Notion API request')
    }
  }
  const open = async () => {
    const store = new EventStore(sim.directory)
    const sink = createIngestor(store.append)
    const checkpoints = store.checkpoints('notion')
    const connector = createNotionConnector(
      { token, pages: [pageId], databases: [database] },
      { fetchImpl, report: (line) => reports.push(line) },
    )
    await connector.start(sink.ingest, checkpoints)
    return {
      position: () => checkpoints.read(account, database, source),
      other: () => checkpoints.read(account, database, other),
      async close() {
        await connector.stop()
        sim.step('counts', sink.counts)
        store.close()
      },
    }
  }
  async function cycle(delay = 120_000) {
    await sim.advance(delay)
    for (let i = 0; i < 14; i++) await sim.advance(350)
  }

  const first = await open()
  let position: unknown
  try {
    await cycle(0)
    assert.deepEqual(reports, [])
    const initial = await read()
    assert.deepEqual(
      initial.notionTargets?.map((item) => item.name),
      ['Handbook', 'Roadmap'],
    )
    assert.deepEqual(
      initial.messages.map((item) => item.text),
      [
        'Handbook\nChecklist\n  Original\n☑ Ship',
        'New search\nDue: 2026-12-31\nPoints: 0\nStatus: Draft\nRanking guide',
      ],
    )
    assert.equal(initial.messages[1]?.notion?.dataSource, 'Features')
    assert.equal((await read('notion?range=1h')).messages.length, 1)
    assert.equal((await read('notion?root=' + database)).messages.length, 1)
    assert.equal((await read('notion?q=Features')).messages[0]?.senderLabel, 'Nora')
    assert.equal((await read('all?kind=notion_page&q=Original')).messages.length, 1)
    assert.equal((await read('all?kind=notion_item')).messages[0]?.messageId, rowId)
    for (const query of [
      'slack?kind=notion_item',
      'notion?kind=dm',
      'notion?group=day',
      'notion?root=bad',
      'all?root=' + database,
    ])
      assert.equal((await app.request(url + query, { headers })).status, 400)
    position = first.position()
    assert.equal(typeof position, 'number')
    const initialOther = first.other()
    stage = 'changed'
    await cycle()
    assert.match(reports[0]!, /502/)
    assert.equal(first.position(), position)
    assert.notEqual(first.other(), initialOther)
    const revised = await read()
    assert.equal(revised.messages.length, 3)
    assert.match(revised.messages[0]!.text, /Edited/)
    assert.equal(revised.notionTargets?.[1]?.status, 'failed')

    const db = new DatabaseSync(join(sim.directory, 'events.sqlite'))
    try {
      db.exec(
        "CREATE TRIGGER fail BEFORE INSERT ON events WHEN NEW.kind='notion_item' BEGIN SELECT RAISE(ABORT,'never-export'); END",
      )
      stage = 'failed'
      await cycle()
      assert.equal(first.position(), position)
      assert.equal((await read()).notionTargets?.[0]?.status, 'denied')
      assert.equal(reports.length, 3)
      db.exec('DROP TRIGGER fail')
      assert.equal(db.prepare('SELECT count(*) n FROM events WHERE raw IS NOT NULL').get()?.n, 0)
    } finally {
      db.close()
    }
  } finally {
    await first.close()
  }
  stage = 'restricted'
  const second = await open()
  try {
    await cycle(0)
    assert.equal(second.position(), position)
    assert.match(reports.at(-1)!, /404/)
    assert.equal((await read('notion?q=Ready')).messages.length, 1)
    assert.equal(calls.includes('blocks/' + uuid(14) + '/children'), false)
    stage = 'restart'
    await cycle()
    assert.equal(since[0], undefined)
    assert.deepEqual(since.slice(1), Array(4).fill(new Date(Number(position)).toISOString()))
    assert.notEqual(second.position(), position)
    const recovered = await read()
    assert.equal(recovered.messages.length, 4)
    assert.equal(
      recovered.notionTargets?.every((target) => target.status === 'ok'),
      true,
    )
    assert.equal((await read('notion?q=Ready')).messages.length, 1)
    await cycle()
    assert.deepEqual((await read()).messages, recovered.messages)
    assert.equal(calls.filter((path) => path === 'pages/' + rowId).length, 3)
    stage = 'limited'
    await sim.advance(120_000)
    const before = calls.length
    await sim.advance(599_999)
    assert.equal(calls.length, before)
    assert.match(reports.at(-1)!, /429/)
    stage = 'hanging'
    await cycle(1)
    assert.equal(calls.at(-1), 'data_sources/' + other + '/query')
  } finally {
    await second.close()
  }
  assert.equal(aborted, true)
  assert.doesNotMatch(reports.join(' '), /never-export|Handbook|Roadmap|Ranking guide/)
  sim.step('reports', reports)
})
