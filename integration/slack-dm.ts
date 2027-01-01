import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { openSlackDm, type DmPreview } from '@piteser/slack/direct'
import { openSlackPersonal } from '@piteser/slack/personal'
import { messagesApi } from '../apps/web/server/app.ts'
import { cookieName, Pairing } from '../apps/web/server/pairing.ts'
import { slackTranslator } from '../apps/web/server/slack-translation.ts'
import readManifest from '../manifest.slack-personal.json' with { type: 'json' }
import sendManifest from '../manifest.slack-dm.json' with { type: 'json' }

const env = {
  PITESER_PAIRED_WEB: 'on',
  PITESER_SLACK_DM_REPLIES: 'on',
  SLACK_USER_TOKEN: 'xoxp-reader',
  SLACK_DM_USER_TOKEN: 'xoxp-sender',
}
const reader = { teamId: 'TTEST', ownerId: 'UOWNER', userToken: env.SLACK_USER_TOKEN }
const auth = { ok: true, user_id: reader.ownerId, user: 'Lee', team_id: reader.teamId }
const verified = (scopes: string, data = {}) =>
  Response.json({ ...auth, ...data }, { headers: { 'x-oauth-scopes': scopes } })
const readScopes = readManifest.oauth_config.scopes.user.join(',')
const writeScopes = sendManifest.oauth_config.scopes.user.join(',')
const origin = 'https://workspace.example'
const url = origin + '/api/slack-personal/dm'
const source = {
  channel: 'DDM',
  message: '1790000001.000100',
  thread: '1790000001.000100',
  sender: 'USAM',
}
const review = { action: 'review', source, text: 'Thanks for checking.' }

test('personal sends require an opt-in paired reader and a distinct owner grant with only chat:write', async () => {
  assert.equal(writeScopes, 'chat:write')
  const slack = await openSlackPersonal(reader, async () => verified(readScopes))
  assert.equal(await openSlackDm({}, slack), undefined)
  assert.equal(await openSlackDm({ ...env, PITESER_SLACK_DM_REPLIES: 'off' }, slack), undefined)
  await assert.rejects(openSlackDm(env, undefined), /paired/)
  for (const invalid of [
    { PITESER_PAIRED_WEB: 'off' },
    { PITESER_SLACK_DM_REPLIES: 'bot' },
    { SLACK_DM_USER_TOKEN: env.SLACK_USER_TOKEN },
    { SLACK_DM_USER_TOKEN: 'xoxb-wrong' },
    { SLACK_DM_USER_TOKEN: '' },
  ])
    await assert.rejects(
      openSlackDm({ ...env, ...invalid }, slack, async () => verified(writeScopes)),
      /paired|separate|on or off/,
    )
  for (const change of [{ user_id: 'UOTHER' }, { bot_id: 'BBOT' }, { team_id: 'TOTHER' }])
    await assert.rejects(
      openSlackDm(env, slack, async () => verified(writeScopes, change)),
      /owner grant/,
    )
  for (const scopes of ['', 'im:read', 'chat:write,channels:read'])
    await assert.rejects(
      openSlackDm(env, slack, async () => verified(scopes)),
      /owner grant/,
    )
  await assert.rejects(
    openSlackDm(env, slack, async () => Response.json({ ok: false, error: 'private' })),
    { message: 'Could not verify SLACK_DM_USER_TOKEN.' },
  )
})

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-dm-'))
  const pairing = new Pairing({ file: join(directory, 'pairing.sqlite'), origin })
  t.after(async () => {
    pairing.close()
    await rm(directory, { recursive: true, force: true })
  })
  const token = pairing.pair(pairing.issue())!
  const headers = {
    origin,
    'x-forwarded-proto': 'https',
    'x-piteser': 'messages',
    'content-type': 'application/json',
    cookie: cookieName + '=' + token,
  }
  const calls: string[] = []
  const posts: Record<string, string>[] = []
  const state = {
    now: Date.now(),
    peer: source.sender,
    im: true,
    user: source.sender,
    original: 'Can you check this?',
    fail: '',
    revoke: false,
    threaded: false,
  }
  const slack = await openSlackPersonal(reader, async (url, init) => {
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer xoxp-reader')
    const method = new URL(url).pathname
    calls.push(method)
    const args = new URLSearchParams(typeof init?.body === 'string' ? init.body : '')
    if (method === '/api/auth.test') return verified(readScopes)
    if (method === '/api/conversations.info')
      return Response.json({ ok: true, channel: { id: 'DDM', is_im: state.im, user: state.peer } })
    if (method === '/api/users.info') {
      if (state.revoke) pairing.revoke(token)
      return Response.json({
        ok: true,
        user: { id: source.sender, is_bot: true, real_name: 'Sam', team_id: reader.teamId },
      })
    }
    assert.equal(
      method,
      state.threaded ? '/api/conversations.replies' : '/api/conversations.history',
    )
    assert.equal(args.get('channel'), 'DDM')
    assert.equal(args.get('latest'), source.message)
    assert.equal(args.get('oldest'), source.message)
    assert.equal(args.get('inclusive'), 'true')
    if (state.threaded && args.get('ts') !== '1790000000.000010')
      return Response.json({ ok: true, messages: [] })
    return Response.json({
      ok: true,
      messages: [
        {
          type: 'message',
          user: state.user,
          bot_id: 'BASSISTANT',
          ts: source.message,
          ...(state.threaded && { thread_ts: args.get('ts') }),
          text: state.original,
        },
      ],
    })
  })
  const dm = await openSlackDm(
    env,
    slack,
    async (url, init) => {
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer xoxp-sender')
      const method = new URL(url).pathname
      if (method === '/api/auth.test') return verified('identify,' + writeScopes)
      assert.equal(method, '/api/chat.postMessage')
      const args = Object.fromEntries(
        new URLSearchParams(typeof init?.body === 'string' ? init.body : ''),
      )
      posts.push(args)
      if (state.fail === 'timeout') throw new Error('private network error')
      if (state.fail === 'response')
        return Response.json({ ok: true, channel: 'COTHER', ts: '1.2' })
      if (state.fail) return Response.json({ ok: false, error: state.fail })
      return Response.json({
        ok: true,
        channel: 'DDM',
        ts: '1790000002.000001',
        message: { user: reader.ownerId },
      })
    },
    () => state.now,
  )
  assert.ok(dm)
  const app = messagesApi(directory, null, undefined, undefined, pairing, undefined, undefined, {
    ...slack,
    dm,
  })
  const post = (
    command: object,
    options: { headers?: Record<string, string>; account?: string; app?: typeof app } = {},
  ) =>
    (options.app ?? app).request(url, {
      method: 'POST',
      headers: { ...headers, ...options.headers },
      body: JSON.stringify({ account: options.account ?? slack.account.id, command }),
    })
  async function preview(command: object = review) {
    const response = await post(command)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const result = await response.text()
    assert.doesNotMatch(result, /xoxp|Bearer/)
    return JSON.parse(result) as DmPreview
  }
  return { directory, pairing, slack, dm, app, headers, post, preview, calls, posts, state }
}

test('drafting is optional, reads only verified DM prose on the host and cannot authorize delivery', async (t) => {
  const { directory, pairing, slack, dm, post, posts, state } = await fixture(t)
  const command = { action: 'draft', source }
  assert.equal((await post(command)).status, 403)
  const settings = {
    PITESER_SLACK_DM_DRAFTS: 'on',
    PITESER_SLACK_DM_REPLIES: 'on',
    PITESER_SLACK_TRANSLATION_MODEL: 'local',
    PITESER_SLACK_TRANSLATION_URL: 'http://127.0.0.1:1234/v1/chat/completions',
  }
  assert.throws(() => slackTranslator({ ...settings, PITESER_SLACK_DM_REPLIES: 'off' }))
  assert.throws(() =>
    slackTranslator({ ...settings, PITESER_SLACK_TRANSLATION_URL: 'https://external.example' }),
  )
  const requests: string[] = []
  const model = slackTranslator(settings, async (url, init) => {
    assert.equal(url, settings.PITESER_SLACK_TRANSLATION_URL)
    assert.equal(init?.redirect, 'error')
    assert.ok(typeof init?.body === 'string')
    requests.push(init.body)
    if (requests.length > 1) throw new Error('private diagnostics')
    return Response.json({
      choices: [
        {
          finish_reason: 'stop',
          message: { role: 'assistant', content: 'I can’t confirm that yet.' },
        },
      ],
    })
  })
  const app = messagesApi(
    directory,
    null,
    undefined,
    undefined,
    pairing,
    undefined,
    undefined,
    { ...slack, dm },
    model,
  )
  state.original = '<@UOWNER> Can you verify <https://internal.example/secret|this change>?'
  assert.equal((await post({ ...command, text: 'Browser supplied prompt' }, { app })).status, 400)
  assert.equal(
    (await post({ ...command, source: { ...source, sender: 'UOTHER' } }, { app })).status,
    422,
  )
  assert.equal(requests.length, 0)
  const response = await post(command, { app })
  assert.deepEqual(await response.json(), { text: 'I can’t confirm that yet.' })
  assert.equal(requests.length, 1)
  const request = JSON.parse(requests[0]!)
  assert.equal(request.tools, undefined)
  assert.equal(request.messages[1].content, 'Can you verify this change?')
  assert.doesNotMatch(requests[0]!, /internal\.example|USAM|UOWNER|xoxp-|Bearer/)
  const failure = await post(command, { app })
  assert.equal(failure.status, 503)
  assert.doesNotMatch(await failure.text(), /private diagnostics/)
  assert.equal(posts.length, 0)
})

test('only an explicit approval by the reviewing device can send the exact DM as its owner once', async (t) => {
  const { directory, pairing, app, headers, post, preview, posts } = await fixture(t)
  const status = (await (
    await app.request(origin + '/api/slack-personal/status', { headers })
  ).json()) as { account: { dmSender: DmPreview['from'] } }
  assert.deepEqual(status.account.dmSender, { id: 'UOWNER', name: 'Lee' })
  const draft = await preview()
  assert.deepEqual(draft.from, status.account.dmSender)
  assert.deepEqual(draft.to, { id: 'USAM', name: 'Sam', bot: true, text: 'Can you check this?' })
  assert.equal(draft.text, review.text)
  assert.equal(draft.threaded, false)
  const command = { action: 'send', revision: draft.revision }
  const other = cookieName + '=' + pairing.pair(pairing.issue())
  assert.equal((await post(command, { headers: { cookie: other } })).status, 422)
  for (const field of [{ text: 'different' }, { channel: 'CCHANNEL' }, { from: 'bot' }, { source }])
    assert.equal((await post({ ...command, ...field })).status, 400)
  assert.equal(posts.length, 0)
  const results = await Promise.all([post(command), post(command)])
  assert.deepEqual(
    results.map((r) => r.status).sort((a, b) => a - b),
    [200, 422],
  )
  assert.deepEqual(await results.find((r) => r.status === 200)!.json(), { status: 'sent' })
  assert.equal((await post(command)).status, 422)
  assert.deepEqual(posts, [
    {
      channel: 'DDM',
      text: review.text,
      mrkdwn: 'false',
      parse: 'none',
      link_names: 'false',
      unfurl_links: 'false',
      unfurl_media: 'false',
      unfurl_app_links: 'false',
    },
  ])
  assert.deepEqual(await readdir(directory), ['pairing.sqlite'])
})

test('DM review rejects unpaired, disabled, cross-account, non-DM and forged sources', async (t) => {
  const { directory, pairing, slack, post, calls, posts, state } = await fixture(t)
  const disabled = messagesApi(
    directory,
    null,
    undefined,
    undefined,
    pairing,
    undefined,
    undefined,
    slack,
  )
  assert.equal((await post(review, { app: disabled })).status, 403)
  assert.equal((await post(review, { headers: { cookie: '' } })).status, 401)
  assert.equal((await post(review, { headers: { origin: 'https://other.example' } })).status, 403)
  assert.equal((await post(review, { account: 'TTEST:UOTHER' })).status, 409)
  for (const field of [
    { source: { ...source, channel: 'CROOM' } },
    { source: { ...source, channel: 'GGROUP' } },
    { text: '  ' },
    { text: 'a'.repeat(4001) },
    { text: 'a\0b' },
    { action: 'post' },
    { token: 'private' },
  ])
    assert.equal((await post({ ...review, ...field })).status, 400)
  for (const sender of ['UOWNER', 'USLACKBOT'])
    assert.equal((await post({ ...review, source: { ...source, sender } })).status, 422)
  assert.deepEqual(calls, ['/api/auth.test'])
  for (const patch of [{ sender: 'UOTHER' }, { channel: 'DOTHER' }, { thread: '100.001' }]) {
    if (patch.thread) state.threaded = true
    assert.equal((await post({ ...review, source: { ...source, ...patch } })).status, 422)
  }
  state.threaded = false
  state.im = false
  assert.equal((await post(review)).status, 422)
  state.im = true
  state.user = 'UOTHER'
  assert.equal((await post(review)).status, 422)
  assert.equal(posts.length, 0)
})

test('cancelled, replaced, expired, edited and revoked reviews never post', async (t) => {
  const { post, preview, posts, state } = await fixture(t)
  const send = (draft: DmPreview) => post({ action: 'send', revision: draft.revision })
  const first = await preview()
  const next = await preview()
  assert.equal((await send(first)).status, 422)
  assert.deepEqual(await (await post({ action: 'cancel', revision: next.revision })).json(), {
    status: 'cancelled',
  })
  assert.equal((await send(next)).status, 422)
  const expired = await preview()
  state.now = expired.expiresAt
  assert.equal((await send(expired)).status, 422)
  const edited = await preview()
  state.original = 'Edited'
  assert.equal((await send(edited)).status, 422)
  const changed = await preview()
  state.peer = 'UOTHER'
  assert.equal((await send(changed)).status, 422)
  state.peer = source.sender
  const revoked = await preview()
  state.revoke = true
  assert.equal((await send(revoked)).status, 401)
  assert.equal(posts.length, 0)
})

test('DM thread replies retain the original thread and never retry an uncertain send', async (t) => {
  const { post, preview, posts, state } = await fixture(t)
  state.threaded = true
  const thread = '1790000000.000010'
  for (const [fail, status] of [
    ['', 'sent'],
    ['missing_scope', 'rejected'],
    ['timeout', 'unknown'],
    ['response', 'unknown'],
  ] as const) {
    state.fail = fail
    const draft = await preview({ ...review, source: { ...source, thread } })
    assert.equal(draft.threaded, true)
    const command = { action: 'send', revision: draft.revision }
    assert.deepEqual(await (await post(command)).json(), { status })
    assert.equal((await post(command)).status, 422)
    assert.equal(posts.at(-1)?.thread_ts, thread)
  }
  assert.equal(posts.length, 4)
})
