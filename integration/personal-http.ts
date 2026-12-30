import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { messagesApi } from '../apps/web/server/app.ts'
import { Pairing, cookieName } from '../apps/web/server/pairing.ts'
import { samplePersonal } from '../demo/personal.ts'

const origin = 'https://paired.example'
const base = '/api/telegram-personal'
const headers = { origin, 'x-piteser': 'messages', 'x-forwarded-proto': 'https' }
const target = { accountId: '401', roomId: '-402' }
async function fixture(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), 'piteser-personal-'))
  const pairing = new Pairing({ file: join(folder, 'pair.sqlite'), origin })
  const client = samplePersonal()
  t.after(async () => {
    await client.close()
    pairing.close()
    await rm(folder, { recursive: true, force: true })
  })
  const app = messagesApi(folder, null, undefined, undefined, pairing, client)
  const pair = () => cookieName + '=' + pairing.pair(pairing.issue())
  const cookie = pair()
  const call = (path: string, body?: object, device = cookie, from = origin) => {
    const form = body instanceof FormData
    return app.request(origin + base + path, {
      headers: {
        ...headers,
        origin: from,
        cookie: device,
        ...(body && !form && { 'content-type': 'application/json' }),
      },
      ...(body && { method: 'POST', body: form ? body : JSON.stringify(body) }),
    })
  }
  return { folder, pairing, client, app, call, cookie, pair }
}

test('only the paired workspace can open Telegram Personal, the bot journal stays independent', async (t) => {
  const { call, folder, app, client, cookie, pairing } = await fixture(t)
  const local = messagesApi(folder, null, undefined, undefined, undefined, client)
  assert.equal(
    (await local.request('http://127.0.0.1' + base, { headers: { 'x-piteser': 'messages' } }))
      .status,
    403,
  )
  for (const path of ['', '/status']) {
    assert.equal((await call(path, undefined, '')).status, 401)
    assert.equal((await call(path, undefined, cookie, 'https://other.invalid')).status, 403)
  }
  const off = messagesApi(folder, null, undefined, undefined, pairing)
  assert.deepEqual(
    await (
      await off.request(origin + base + '/status', { headers: { ...headers, cookie } })
    ).json(),
    { status: 'off', sample: false },
  )
  const state = await call('/status')
  assert.equal(state.headers.get('cache-control'), 'no-store')
  const summary = await state.text()
  assert.match(summary, /"status":"ready"/)
  assert.doesNotMatch(summary, /Alex|Design studio|prints/)
  assert.equal((await call('/invoke', { _: 'getMe' })).status, 404)
  assert.equal((await call('?limit=101')).status, 400)
  assert.equal((await call('/access', { ...target, approve: true })).status, 403)
  const list = await call('')
  assert.equal(list.status, 200)
  assert.doesNotMatch(await list.text(), /proofs|studio at three/)
  assert.equal((await call('/messages', target)).status, 403)
  assert.equal(
    (await call('/access', { ...target, approve: true }, cookie, 'https://other.invalid')).status,
    403,
  )
  assert.equal((await call('/access', { ...target, approve: true })).status, 200)
  assert.match(await (await call('/messages', target)).text(), /proofs/)
  assert.equal((await call('/messages', { ...target, roomId: '403' })).status, 403)
  assert.equal((await call('/messages', { ...target, accountId: '402' })).status, 409)
  assert.deepEqual(await readdir(folder), ['pair.sqlite'])
  const bot = await app.request(origin + '/api/telegram', { headers: { ...headers, cookie } })
  assert.equal(bot.status, 200)
  assert.doesNotMatch(await bot.text(), /Alex Morgan|Design studio|proofs/)
})

test('the paired device owns a single-use review which another device can invalidate by revoking access', async (t) => {
  const { app, call, cookie, pair } = await fixture(t)
  const other = pair()
  await call('')
  await call('', undefined, other)
  await call('/access', { ...target, approve: true })
  const draft = async () => {
    const response = await call('/draft', { ...target, text: 'Only send this after review.' })
    assert.equal(response.status, 200)
    return ((await response.json()) as { revision: string }).revision
  }
  const decide = (revision: string, device = cookie) =>
    call('/decide', { ...target, revision, approve: true }, device)
  const revision = await draft()
  assert.equal((await decide(revision, other)).status, 409)
  assert.equal(
    (await call('/decide', { ...target, revision, approve: true, text: 'changed' })).status,
    400,
  )
  await call('/access', { ...target, approve: false }, other)
  assert.equal((await decide(revision)).status, 403)
  await call('/access', { ...target, approve: true })
  assert.equal((await decide(revision)).status, 409)
  const fresh = await draft()
  assert.equal((await decide(fresh)).status, 200)
  assert.equal((await decide(fresh)).status, 409)
  const value = await (await call('/messages', target)).text()
  assert.equal(value.split('Only send this after review.').length - 1, 1)
  const pending = await draft()
  await app.request(origin + '/api/session', { method: 'DELETE', headers: { ...headers, cookie } })
  assert.equal((await decide(pending)).status, 401)
  assert.equal((await decide(pending, other)).status, 409)
})

test('file reviews pin validated bytes, require approval and check room access on download', async (t) => {
  const { call } = await fixture(t)
  await call('')
  await call('/access', { ...target, approve: true })
  const upload = (file: File) => {
    const form = new FormData()
    for (const [key, value] of Object.entries({ ...target, text: 'A file' })) form.set(key, value)
    form.set('file', file)
    return call('/file-draft', form)
  }
  const bytes = 'A small text file.'
  assert.equal((await upload(new File([bytes], 'wrong.png', { type: 'image/png' }))).status, 415)
  const review = await upload(new File([bytes], 'notes.txt', { type: 'text/plain' }))
  assert.equal(review.status, 200)
  const draft = (await review.json()) as { revision: string; file: { size: number } }
  assert.equal(draft.file.size, bytes.length)
  assert.doesNotMatch(JSON.stringify(draft), /small text file/)
  const result = await call('/decide', { ...target, approve: true, revision: draft.revision })
  const { messageId } = (await result.json()) as { messageId: string }
  const read = () => call('/file', { ...target, messageId })
  assert.equal((await read()).status, 403)
  await call('/messages', target)
  const download = await read()
  assert.equal(download.headers.get('content-disposition'), 'attachment')
  assert.equal(await download.text(), bytes)
  await call('/access', { ...target, approve: false })
  assert.equal((await read()).status, 403)
})

test('paired inbox and agent routes enforce distinct chat and host permissions', async (t) => {
  const original = process.env
  process.env = { PITESER_TOOLS: 'on' }
  t.after(() => {
    process.env = original
  })
  const { call, app, cookie } = await fixture(t)
  assert.equal((await call('/inbox', undefined, '')).status, 401)
  assert.deepEqual(await (await call('/inbox')).json(), { entries: [], partial: false })
  await call('')
  const { room } = (await (await call('/access', { ...target, approve: true })).json()) as {
    room: { accessVersion: string }
  }
  const inbox = await call('/inbox')
  assert.equal(inbox.headers.get('cache-control'), 'no-store')
  const value = await inbox.text()
  assert.match(value, /Design studio/)
  assert.doesNotMatch(value, /Weekend rides|cover sketches|contextVersion/)
  assert.doesNotMatch(
    await (await app.request(origin + '/api/all', { headers: { ...headers, cookie } })).text(),
    /studio|proofs/,
  )
  const input = {
    ...target,
    accessVersion: room.accessVersion,
    task: 'draft',
    prompt: 'Draft a reply',
    messages: [],
    consent: false,
    provider: 'cod',
  }
  assert.equal((await call('/agent', input, '')).status, 401)
  assert.equal((await call('/agent', input, cookie, 'https://elsewhere.example')).status, 403)
  assert.equal((await call('/agent', input)).status, 403)
  await call('/access', { ...target, approve: false })
  assert.deepEqual(await (await call('/inbox')).json(), { entries: [], partial: false })
})

test('private Work sources require pairing and are separate from global and bot history', async (t) => {
  const { call, app, cookie } = await fixture(t)
  await call('')
  const grant = (await (await call('/access', { ...target, approve: true })).json()) as {
    room: { accessVersion: string }
  }
  const list = (await (await call('?approved=1')).json()) as {
    approvedCount: number
    rooms: { id: string }[]
  }
  assert.equal(list.approvedCount, 1)
  assert.deepEqual(
    list.rooms.map((r) => r.id),
    [target.roomId],
  )
  const { accessVersion } = grant.room
  const history = (await (await call('/messages', { ...target, accessVersion })).json()) as {
    messages: { id: string }[]
  }
  const action = { ...target, accessVersion, messageId: history.messages[0]!.id }
  assert.equal((await call('/work', action, '')).status, 401)
  assert.equal((await call('/work', action)).status, 200)
  const detail = await app.request(origin + '/api/requests/1', { headers: { ...headers, cookie } })
  const data = (await detail.json()) as { item: { eventRef: { eventId: string } } }
  assert.doesNotMatch(JSON.stringify(data), /proofs|studio|Mira Chen|-402/)
  const key = data.item.eventRef.eventId
  assert.equal((await call('/source', { key }, '')).status, 401)
  assert.equal((await call('/source', { key }, cookie, 'https://other.invalid')).status, 403)
  assert.match(await (await call('/source', { key })).text(), /print proofs/)
  for (const name of ['all', 'telegram']) {
    const feed = await app.request(origin + '/api/' + name, { headers: { ...headers, cookie } })
    assert.doesNotMatch(await feed.text(), /Telegram Personal|proofs|studio/)
  }
  await call('/revoke-all', { accountId: target.accountId, confirm: true })
  assert.equal((await call('/source', { key })).status, 403)
})
