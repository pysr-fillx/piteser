import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { normalize, readSettings } from '@piteser/slack'
import {
  openSlackPersonal,
  readSlackPersonalSettings,
  SlackReadError,
} from '@piteser/slack/personal'
import { messagesApi } from '../apps/web/server/app.ts'
import { cookieName, Pairing } from '../apps/web/server/pairing.ts'
import { env, identity, message, settings } from '../demo/fixture.ts'
import manifest from '../manifest.slack-personal.json' with { type: 'json' }

const scopes = manifest.oauth_config.scopes.user.join(',')
const auth = { ok: true, user_id: 'UOWNER', team_id: 'TTEST', team: 'Studio' }
const enabled = {
  ...env,
  PITESER_PAIRED_WEB: 'on',
  PITESER_SLACK_PERSONAL: 'on',
  SLACK_USER_TOKEN: 'xoxp-fixture',
}
const account = readSlackPersonalSettings(enabled)!
const authResponse = (data = {}, granted = scopes) =>
  Response.json(
    { ...auth, ...data },
    {
      headers: granted ? { 'x-oauth-scopes': granted } : {},
    },
  )
const origin = 'https://piteser.example'
const url = origin + '/api/slack-personal'
const base = {
  origin,
  'x-forwarded-proto': 'https',
  'x-piteser': 'messages',
  'content-type': 'application/json',
}

test('Slack Personal is opt-in, requires pairing, and cannot replace the bot identity', async () => {
  assert.equal(readSlackPersonalSettings({ ...enabled, PITESER_SLACK_PERSONAL: 'off' }), undefined)
  assert.equal(readSlackPersonalSettings(env), undefined)
  assert.deepEqual(readSettings(enabled), settings)
  assert.throws(
    () => readSlackPersonalSettings({ ...enabled, PITESER_PAIRED_WEB: 'off' }),
    /paired/,
  )
  assert.throws(() => readSlackPersonalSettings({ ...enabled, SLACK_USER_TOKEN: 'xoxb-wrong' }), {
    message: 'Check SLACK_USER_TOKEN in .env.',
  })
  const check = (fields = {}, granted = scopes) =>
    openSlackPersonal(account, async () => authResponse(fields, granted))
  for (const fields of [{ team_id: 'TOTHER' }, { user_id: 'UOTHER' }, { bot_id: 'BBOT' }])
    await assert.rejects(check(fields), /SLACK_OWNER_ID/)
  await assert.rejects(check({}, ''), /verify/)
  for (const granted of [scopes, 'identify,' + scopes]) {
    assert.equal((await check({}, granted)).account.id, 'TTEST:UOWNER')
    await assert.rejects(check({}, granted.replace('mpim:history,', '')), /mpim:history/)
    await assert.rejects(check({}, granted + ',chat:write'), /read-only/)
    await assert.rejects(check({}, granted + ',files:read'), /read-only/)
  }
  await assert.rejects(check({ ok: false, error: 'xoxp-private' }), {
    message: 'Slack Personal auth.test failed. Check SLACK_USER_TOKEN and the network.',
  })
  const anonymous = await check({}, scopes.replace(',users:read', ''))
  assert.deepEqual(await anonymous.people(), { items: [] })
  const verified = { ...identity, appVerified: true }
  assert.equal(
    normalize(
      message(
        {},
        {
          authorizations: [{ user_id: 'UOWNER', is_bot: false, team_id: 'TTEST' }],
        },
      ),
      verified,
    ),
    'ignored',
  )
  assert.equal(typeof normalize(message(), verified), 'object')
})

async function paired(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-slack-personal-'))
  const pairing = new Pairing({ file: join(directory, 'pairing.sqlite'), origin })
  t.after(async () => {
    pairing.close()
    await rm(directory, { recursive: true, force: true })
  })
  const token = pairing.pair(pairing.issue())!
  const headers = { ...base, cookie: cookieName + '=' + token }
  return { directory, pairing, headers, token }
}

test('only paired reads reach Slack. Personal history, threads and names stay out of the journal', async (t) => {
  const { directory, pairing, headers } = await paired(t)
  const calls: { method: string; args: Record<string, string> }[] = []
  const client = await openSlackPersonal(account, async (url, init) => {
    assert.equal(new URL(url).origin, 'https://slack.com')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer xoxp-fixture')
    const method = new URL(url).pathname.slice('/api/'.length)
    const args = Object.fromEntries(
      new URLSearchParams(typeof init?.body === 'string' ? init.body : ''),
    )
    calls.push({ method, args })
    const next = { response_metadata: { next_cursor: 'next+/=' } }
    const root = {
      type: 'message',
      user: 'UOTHER',
      ts: '1711000001.100000',
      text: 'private hello',
      reply_count: 1,
    }
    switch (method) {
      case 'auth.test':
        return authResponse()
      case 'conversations.list':
        return Response.json({
          ok: true,
          channels: args.cursor
            ? [{ id: 'CARCH', name: 'old', is_archived: true }]
            : [
                { id: 'CPUBLIC', name: 'town', is_member: false },
                { id: 'CPRIVATE', name: 'studio', is_private: true },
                { id: 'DDM', is_im: true, user: 'UOTHER' },
                { id: 'GTEAM', name: 'group', is_mpim: true, is_group: true, is_private: true },
              ],
          ...(!args.cursor && next),
        })
      case 'users.list':
        return Response.json({
          ok: true,
          members: [{ id: 'UOTHER', profile: { display_name: 'Sam', email: 'do-not-include' } }],
          ...next,
        })
      case 'conversations.history':
        return Response.json({
          ok: true,
          messages: [
            { ...root, edited: { user: 'UOTHER' }, token: 'do-not-include', raw: 'do-not-include' },
            {
              ...root,
              ts: '1711000000.000000',
              user: 'UOWNER',
              text: '',
              files: [
                {
                  id: 'FFILE',
                  name: 'budget.pdf',
                  size: 0,
                  url_private_download: 'do-not-include',
                },
              ],
            },
            { ...root, hidden: true, text: 'do-not-include' },
            { ...root, subtype: 'tombstone', text: 'do-not-include' },
            {
              type: 'message',
              ts: '1710999999.123456',
              bot_id: 'BNOTICE',
              blocks: [
                { type: 'section', text: { type: 'mrkdwn', text: 'Build ready' } },
                { type: 'actions', elements: [{ type: 'button', value: 'do-not-include' }] },
              ],
            },
          ],
          ...next,
        })
      case 'conversations.replies':
        return Response.json({
          ok: true,
          messages: [
            root,
            {
              type: 'message',
              ts: '1711000002.000000',
              thread_ts: root.ts,
              user: 'UOWNER',
              text: 'my answer',
            },
          ],
          ...next,
        })
      default:
        throw new Error('Unexpected Slack method')
    }
  })
  const api = messagesApi(
    directory,
    null,
    undefined,
    undefined,
    pairing,
    undefined,
    undefined,
    client,
  )
  const body = (query: object, id = client.account.id) => JSON.stringify({ account: id, query })
  const request = (query: object, id?: string) =>
    api.request(url, { method: 'POST', headers, body: body(query, id) })
  const rooms = { read: 'rooms' }
  const history = { read: 'messages', channel: 'DDM' }
  const local = messagesApi(
    directory,
    null,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    client,
  )
  const localUrl = 'http://127.0.0.1'
  assert.equal(
    (
      await local.request(localUrl + '/api/slack-personal', {
        method: 'POST',
        headers: { ...headers, origin: localUrl },
        body: body(rooms),
      })
    ).status,
    403,
  )
  assert.equal((await api.request(url + '/status', { headers: base })).status, 401)
  assert.equal(
    (await api.request(url, { method: 'POST', headers: base, body: body(rooms) })).status,
    401,
  )
  assert.equal(
    (
      await api.request(url, {
        method: 'POST',
        headers: { ...headers, origin: 'https://other.example' },
        body: body(rooms),
      })
    ).status,
    403,
  )
  assert.equal((await request(rooms, 'TTEST:UOTHER')).status, 409)
  for (const invalid of [
    { read: 'chat.postMessage' },
    { ...rooms, token: 'xoxp-other' },
    { ...history, channel: 'wrong' },
    { ...history, thread: 'bad' },
    { ...history, limit: 500 },
  ])
    assert.equal((await request(invalid)).status, 400)
  assert.equal(calls.length, 1)
  const status = await api.request(url + '/status', { headers })
  assert.deepEqual(await status.json(), { status: 'ready', account: client.account })
  const first = await request(rooms)
  assert.equal(first.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await first.json(), await client.rooms())
  const page = await client.rooms()
  assert.deepEqual(
    page.items.map((r) => r.type),
    ['public', 'private', 'dm', 'group'],
  )
  assert.equal(calls.at(-1)?.args.types, 'public_channel,private_channel,im,mpim')
  assert.equal(calls.at(-1)?.args.exclude_archived, 'false')
  assert.equal((await client.rooms(page.next?.cursor)).items[0]?.archived, true)
  assert.equal(calls.at(-1)?.args.cursor, 'next+/=')
  assert.deepEqual(await (await request({ read: 'people' })).json(), {
    items: [{ id: 'UOTHER', name: 'Sam' }],
    next: { cursor: 'next+/=' },
  })
  const messages = await request({ ...history, cursor: 'next+/=' })
  assert.equal(calls.at(-1)?.args.cursor, 'next+/=')
  const content = await messages.text()
  assert.doesNotMatch(content, /do-not-include|xoxp|xoxb/)
  const { items, next } = JSON.parse(content)
  assert.equal(items.length, 3)
  assert.equal(items[0].text, 'private hello')
  assert.deepEqual(items[1].attachments, [{ ref: 'FFILE', name: 'budget.pdf', size: 0 }])
  assert.equal(items[2].text, 'Build ready')
  assert.equal(next.cursor, 'next+/=')
  const replies = await request({ ...history, thread: items[0].threadId, cursor: 'reply-page' })
  assert.match(await replies.text(), /my answer/)
  assert.deepEqual(calls.at(-1), {
    method: 'conversations.replies',
    args: {
      ts: '1711000001.100000',
      channel: 'DDM',
      limit: '100',
      cursor: 'reply-page',
    },
  })
  assert.deepEqual(await readdir(directory), ['pairing.sqlite'])
  for (const source of ['slack', 'all']) {
    const result = await api.request(origin + '/api/' + source, { headers })
    assert.equal(result.status, 200)
    assert.doesNotMatch(await result.text(), /private hello|my answer|budget.pdf/)
  }
})

test('rate limits apply across reads of the same method and provider errors are sanitized', async () => {
  let reads = 0
  const client = await openSlackPersonal(account, async (url) => {
    const method = new URL(url).pathname
    if (method.endsWith('auth.test')) return authResponse()
    if (method.endsWith('conversations.history')) {
      reads++
      return new Response('provider-only', { status: 429, headers: { 'Retry-After': '60' } })
    }
    return Response.json({ ok: false, error: 'provider-only' })
  })
  for (const channel of ['DDM', 'CTOWN']) {
    await assert.rejects(
      client.messages({ read: 'messages', channel }),
      (e) =>
        e instanceof SlackReadError &&
        !!e.retryAfter &&
        e.retryAfter <= 60 &&
        !e.message.includes('provider-only'),
    )
  }
  assert.equal(reads, 1)
  await assert.rejects(client.rooms(), { message: 'Could not read Slack Personal. Try again.' })
})

test('time pagination preserves exact Slack timestamps and moves forward for replies', async () => {
  const stamp = '1700000000.000006'
  const calls: URLSearchParams[] = []
  const client = await openSlackPersonal(account, async (url, init) => {
    if (new URL(url).pathname.endsWith('auth.test')) return authResponse()
    const args = new URLSearchParams(typeof init?.body === 'string' ? init.body : '')
    calls.push(args)
    return Response.json({
      ok: true,
      messages: [{ type: 'message', ts: stamp, text: 'a' }],
      has_more: !args.has('latest') && !args.has('oldest'),
    })
  })
  const query = { read: 'messages', channel: 'CSTUDIO' } as const
  const first = await client.messages(query)
  assert.deepEqual(first.next, { boundary: stamp })
  assert.equal((await client.messages({ ...query, ...first.next })).next, undefined)
  assert.equal(calls.at(-1)?.get('latest'), stamp)
  await client.messages({ ...query, thread: '1700000000.000001', ...first.next })
  assert.equal(calls.at(-1)?.get('oldest'), stamp)
})

test('a device revoked during a Slack read cannot receive the response', async (t) => {
  const { directory, pairing, headers, token } = await paired(t)
  const client = await openSlackPersonal(account, async (url) => {
    if (new URL(url).pathname.endsWith('auth.test')) return authResponse()
    pairing.revoke(token)
    return Response.json({ ok: true, channels: [{ id: 'CSENSITIVE', name: 'private' }] })
  })
  const api = messagesApi(
    directory,
    null,
    undefined,
    undefined,
    pairing,
    undefined,
    undefined,
    client,
  )
  const result = await api.request(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ account: client.account.id, query: { read: 'rooms' } }),
  })
  assert.equal(result.status, 401)
  assert.equal(await result.text(), '')
})
