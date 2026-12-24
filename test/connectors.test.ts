import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Agent, Store, connectors } from '@piteser/agent'

const signal = new AbortController().signal
const query = 'issue & owner:me + 日本語'
const gmailBase = 'https://gmail.googleapis.com/gmail/v1/users/me/messages'

// Exercise the actual Request serialization without making provider calls.
function fixture(env: NodeJS.ProcessEnv, ...responses: Response[]) {
  const requests: Request[] = []
  const services = connectors(env, async (url, init) => {
    const request = new Request(url, init)
    requests.push(request)
    assert.equal(request.redirect, 'error')
    return responses.shift() ?? assert.fail('Unexpected provider request')
  })
  return { ...services, requests }
}

test('only public GitHub lookup is available without credentials', async () => {
  const { connections, lookup, requests } = fixture(
    { PITESER_NOTION_TOKEN: '  ', PITESER_GMAIL_REFRESH_TOKEN: 'incomplete' },
    Response.json({ items: [] }),
  )
  assert.deepEqual(
    connections.filter((c) => c.available).map((c) => c.id),
    ['github'],
  )
  await assert.rejects(lookup('notion', query, signal), /not connected/)
  await assert.rejects(lookup('gmail', query, signal), /not connected/)
  assert.deepEqual(await lookup('github', query, signal), [])
  assert.equal(requests.length, 1)
  assert.equal(requests[0]!.headers.has('authorization'), false)
})

test('GitHub searches preserve a single query and project at most five issue summaries', async () => {
  const items = Array.from({ length: 7 }, (_, index) => ({
    title: 'Issue ' + index,
    state: 'open',
    html_url: 'https://github.com/org/repo/issues/' + index,
    body: 'Unrequested content',
  }))
  const { lookup, requests, connections } = fixture(
    { PITESER_GITHUB_TOKEN: ' github-fixture ', PITESER_NOTION_TOKEN: 'notion-fixture' },
    Response.json({ items }),
  )
  assert.doesNotMatch(JSON.stringify(connections), /-fixture/)
  const results = await lookup('github', query, signal)
  assert.deepEqual(
    results,
    items
      .slice(0, 5)
      .map((item) => ({ title: item.title, url: item.html_url, detail: item.state })),
  )
  const request = requests[0]!
  assert.equal(request.method, 'GET')
  assert.equal(request.headers.get('authorization'), 'Bearer github-fixture')
  const url = new URL(request.url)
  assert.equal(url.origin + url.pathname, 'https://api.github.com/search/issues')
  assert.deepEqual(
    [...url.searchParams],
    [
      ['q', query],
      ['per_page', '5'],
    ],
  )
})

test('Notion search reads page and data source titles without returning the other properties', async () => {
  const url = 'https://www.notion.so/workspace/page'
  const title = [{ plain_text: 'Project ' }, { plain_text: 'notes' }]
  const { lookup, requests } = fixture(
    { PITESER_NOTION_TOKEN: 'notion-fixture' },
    Response.json({
      results: [
        { object: 'page', url, properties: { Name: { title }, Notes: { value: 'private' } } },
        { object: 'data_source', url: 'https://team.notion.site/db', title },
        { object: 'page', url },
      ],
    }),
  )
  assert.deepEqual(await lookup('notion', query, signal), [
    { title: 'Project notes', url, detail: 'page' },
    { title: 'Project notes', url: 'https://team.notion.site/db', detail: 'data_source' },
    { title: 'Untitled', url, detail: 'page' },
  ])
  const request = requests[0]!
  assert.equal(request.method, 'POST')
  assert.equal(request.url, 'https://api.notion.com/v1/search')
  assert.equal(request.headers.get('authorization'), 'Bearer notion-fixture')
  assert.match(request.headers.get('notion-version')!, /^\d{4}-\d{2}-\d{2}$/)
  assert.deepEqual(await request.json(), { query, page_size: 5 })
})

const oauth = {
  PITESER_GOOGLE_CLIENT_ID: 'client-id',
  PITESER_GOOGLE_CLIENT_SECRET: 'client-secret',
  PITESER_GMAIL_REFRESH_TOKEN: 'refresh-fixture',
}

test('Gmail exchanges refresh credentials only at OAuth and limits reads to Subject and From metadata', async () => {
  const messages = Array.from({ length: 7 }, (_, i) => ({ id: 'msg_' + i }))
  const { lookup, connections, requests } = fixture(
    oauth,
    Response.json({ access_token: 'access-fixture' }),
    Response.json({ messages }),
    ...messages.slice(0, 5).map(({ id }, i) =>
      Response.json({
        payload: {
          headers:
            i === 0
              ? []
              : [
                  { name: 'SUBJECT', value: id },
                  { name: 'from', value: 'Sender' },
                ],
          body: { data: 'Not requested' },
        },
      }),
    ),
  )
  assert.equal(connections.find((c) => c.id === 'gmail')?.available, true)
  assert.doesNotMatch(JSON.stringify(connections), /client-secret|refresh-fixture/)
  const results = await lookup('gmail', query, signal)
  assert.deepEqual(
    results,
    messages.slice(0, 5).map(({ id }, i) => ({
      title: i === 0 ? '(No subject)' : id,
      detail: i === 0 ? '' : 'Sender',
      url: 'https://mail.google.com/mail/u/0/#all/' + id,
    })),
  )
  assert.equal(requests.length, 7)
  const token = requests[0]!
  assert.equal(token.url, 'https://oauth2.googleapis.com/token')
  assert.equal(token.method, 'POST')
  assert.equal(token.headers.has('authorization'), false)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(await token.text())), {
    client_id: 'client-id',
    client_secret: 'client-secret',
    refresh_token: 'refresh-fixture',
    grant_type: 'refresh_token',
  })
  for (const request of requests.slice(1)) {
    assert.equal(request.method, 'GET')
    assert.equal(request.headers.get('authorization'), 'Bearer access-fixture')
  }
  const list = new URL(requests[1]!.url)
  assert.equal(list.origin + list.pathname, gmailBase)
  assert.deepEqual(
    [...list.searchParams],
    [
      ['q', query],
      ['maxResults', '5'],
    ],
  )
  for (const [index, request] of requests.slice(2).entries()) {
    const url = new URL(request.url)
    assert.equal(url.origin + url.pathname, gmailBase + '/msg_' + index)
    assert.deepEqual(
      [...url.searchParams],
      [
        ['format', 'metadata'],
        ['metadataHeaders', 'Subject'],
        ['metadataHeaders', 'From'],
      ],
    )
  }
})

test('a Gmail access token skips refresh, and failed refresh stops before search', async () => {
  const access = fixture(
    { ...oauth, PITESER_GMAIL_ACCESS_TOKEN: 'direct' },
    Response.json({ resultSizeEstimate: 0 }),
  )
  assert.deepEqual(await access.lookup('gmail', query, signal), [])
  assert.equal(access.requests.length, 1)
  assert.equal(access.requests[0]!.headers.get('authorization'), 'Bearer direct')
  const denied = fixture(oauth, new Response('Private provider message', { status: 401 }))
  await assert.rejects(denied.lookup('gmail', query, signal), {
    message: 'Gmail authorization failed.',
  })
  assert.equal(denied.requests.length, 1)
})

test('provider responses must contain usable service links and message identifiers', async () => {
  const { lookup, requests } = fixture(
    { PITESER_NOTION_TOKEN: 'notion-fixture', PITESER_GMAIL_ACCESS_TOKEN: 'gmail-fixture' },
    Response.json({
      items: [{ title: 'issue', state: 'open', html_url: 'https://example.org/issue' }],
    }),
    Response.json({ results: [{ object: 'page', url: 'https://example.org/notion' }] }),
    Response.json({ messages: [{ id: 'not/a/message-id' }] }),
  )
  for (const service of ['github', 'notion', 'gmail'] as const)
    await assert.rejects(lookup(service, query, signal))
  assert.equal(requests.length, 3)
})

test('cancellation propagates to an in-flight provider request', async () => {
  const controller = new AbortController()
  const { lookup } = connectors({}, async (url, init) => {
    const request = new Request(url, init)
    await Promise.resolve()
    request.signal.throwIfAborted()
    return Response.json({ items: [] })
  })
  const running = lookup('github', query, controller.signal)
  controller.abort()
  await assert.rejects(running, { name: 'AbortError' })
})

test('lookups wait for approval and keep provider errors out of persisted state', async (t) => {
  const services = fixture(
    { PITESER_GITHUB_TOKEN: 'github-fixture' },
    new Response('Private provider message', { status: 403 }),
  )
  const agent = new Agent(
    new Store(':memory:'),
    { providers: () => [], generate: () => assert.fail('Unexpected model request') },
    services,
  )
  t.after(() => agent.close())
  await agent.dispatch('search', { type: 'lookup.request', service: 'github', query }, 'web')
  const approval = agent.snapshot().approvals[0]!
  assert.equal(approval.status, 'pending')
  assert.equal(services.requests.length, 0)
  const reply = await agent.dispatch(
    'accept',
    { type: 'approval.decide', id: approval.id, approve: true },
    'web',
  )
  const snapshot = agent.snapshot()
  assert.equal(services.requests.length, 1)
  assert.equal(snapshot.approvals[0]?.status, 'failed')
  assert.doesNotMatch(reply + JSON.stringify(snapshot), /github-fixture|Private provider message/)
})
