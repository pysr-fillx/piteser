import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { normalize } from '@piteser/slack'
import { EventStore } from '../apps/bot/src/store.ts'
import { snapshot } from '../apps/web/contract.ts'
import { messagesApi } from '../apps/web/server/app.ts'
import { cookieName, Pairing } from '../apps/web/server/pairing.ts'
import { slackTranslator } from '../apps/web/server/slack-translation.ts'
import { slackParts, translationText } from '../apps/web/src/components/message-format.ts'
import { identity, message } from '../demo/fixture.ts'

const origin = 'https://workspace.example'
const settings = {
  PITESER_SLACK_TRANSLATION_URL: 'http://127.0.0.1:8080/v1/chat/completions',
  PITESER_SLACK_TRANSLATION_MODEL: 'local',
  PITESER_SLACK_TRANSLATION_API_KEY: 'fixture-only',
}
const korean =
  '<@UOWNER> 오늘 `deploy` 후 <https://example.org/private|일정>을 확인해 주세요. :wave:'
const masked = '오늘 ⟦1⟧ 후 일정을 확인해 주세요.'
const english = 'Please check the schedule after ⟦1⟧ today.'
const reply = (content: string) =>
  Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] })

async function fixture(t: TestContext, transport: typeof fetch) {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-translate-'))
  const pairing = new Pairing({ origin, file: join(directory, 'pairing.sqlite') })
  const token = pairing.pair(pairing.issue())!
  const headers = {
    origin,
    'x-forwarded-proto': 'https',
    'x-piteser': 'messages',
    'content-type': 'application/json',
    cookie: cookieName + '=' + token,
  }
  t.after(async () => {
    pairing.close()
    await rm(directory, { recursive: true, force: true })
  })
  const store = new EventStore(directory)
  try {
    const delivery = normalize(message({ text: korean }), identity)
    assert.ok(typeof delivery === 'object')
    store.append(delivery)
    store.appendLocal('manual', 'manual', korean)
  } finally {
    store.close()
  }

  const translator = slackTranslator(settings, transport)!
  const app = messagesApi(
    directory,
    null,
    undefined,
    undefined,
    pairing,
    undefined,
    undefined,
    undefined,
    translator,
  )
  const read = async () =>
    snapshot.parse(await (await app.request(origin + '/api/all', { headers })).json())
  const page = await read()
  assert.equal(page.messages.find((m) => m.source === 'manual')?.translationKey, undefined)
  const row = page.messages.find((m) => m.source === 'slack')!
  assert.equal(row.text, korean)
  assert.ok(row.translationKey)
  const path = '/api/slack/translate'
  const body = { key: row.translationKey, text: masked }
  const post = (input: object = body, extra = {}) =>
    app.request(origin + path, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(input),
    })
  return { pairing, token, body, post, read }
}

test('translation requires an explicit local model and skips English and non-prose', async () => {
  assert.equal(
    slackTranslator({
      PITESER_WORK_AGENT_MODEL: 'work',
      PITESER_SLACK_AGENT_URL: 'https://example.org',
    }),
    undefined,
  )
  for (const url of [
    '',
    'https://example.org/chat',
    'http://127.0.0.1.example.org/',
    'http://user@127.0.0.1/',
  ])
    assert.throws(() => slackTranslator({ ...settings, PITESER_SLACK_TRANSLATION_URL: url }))
  assert.throws(() => slackTranslator({ ...settings, PITESER_SLACK_TRANSLATION_MODEL: '' }))

  const translator = slackTranslator(settings, async () => assert.fail('Unexpected inference'))!
  for (const text of [
    '',
    'Done',
    'Please review this change.',
    '👋 :wave: :custom_icon: 2026',
    '<@UOWNER> <#CTEST|한국어> `안녕하세요`',
    '```\n안녕하세요\n```',
    '<https://example.org/서울>',
  ])
    assert.deepEqual(await translator.offer({ text }, 'device'), { text })
  for (const text of [
    '네',
    'LGTM 감사합니다!',
    'สวัสดีครับ',
    'こんにちは',
    '¿Podemos publicar el nuevo diseño hoy?',
    'Bonjour tout le monde',
  ]) {
    const result = await translator.offer({ text }, 'device')
    assert.ok('translationKey' in result, text)
  }
})

test('a paired Slack read authorizes only that prose for that device and leaves the journal intact', async (t) => {
  const calls: { url: string; init: RequestInit | undefined }[] = []
  const { pairing, body, post, read } = await fixture(t, async (url, init) => {
    assert.ok(typeof url === 'string')
    calls.push({ url, init })
    return reply(english)
  })
  const other = cookieName + '=' + pairing.pair(pairing.issue())
  assert.equal((await post(body, { cookie: '' })).status, 401)
  assert.equal((await post(body, { cookie: other })).status, 403)
  assert.equal((await post(body, { origin: 'https://other.example' })).status, 403)
  assert.equal((await post({ ...body, text: '다른 메시지' })).status, 403)
  assert.equal((await post({ ...body, model: 'other' })).status, 400)
  assert.equal((await post(body, { 'content-type': 'text/plain' })).status, 415)
  assert.equal(calls.length, 0)
  const response = await post()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { english })
  assert.equal(calls.length, 1)
  const { url, init } = calls[0]!
  assert.equal(url, settings.PITESER_SLACK_TRANSLATION_URL)
  assert.equal(init?.redirect, 'error')
  assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-only')
  assert.ok(typeof init?.body === 'string')
  const request = JSON.parse(init.body)
  assert.equal(request.model, 'local')
  assert.equal(request.tools, undefined)
  assert.equal(request.messages.length, 2)
  assert.deepEqual(request.messages[1], { role: 'user', content: masked })
  assert.doesNotMatch(init.body, /UOWNER|deploy|private|fixture-only/)
  const source = translationText(slackParts({ text: korean }, { UOWNER: 'Sam' }))
  assert.equal(source.text, masked)
  assert.equal(source.restore(english), '@Sam Please check the schedule after deploy today. 👋')
  assert.equal(source.restore('Dropped placeholders'), undefined)
  assert.equal(source.restore(english + '⟦1⟧'), undefined)
  const latest = (await read()).messages.find((m) => m.source === 'slack')!
  assert.equal(latest.text, korean)
  assert.equal(latest.translationKey, body.key)
})

test('translation failures stay private and revocation discards pending answers', async (t) => {
  let attempts = 0
  const started = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<Response>()
  const { pairing, token, post } = await fixture(t, async () => {
    if (!attempts++) throw new Error('private model diagnostics')
    started.resolve()
    return answer.promise
  })
  const failed = await post()
  assert.equal(failed.status, 503)
  assert.equal(await failed.text(), '')
  const pending = post()
  await started.promise
  pairing.revoke(token)
  answer.resolve(reply(english))
  const revoked = await pending
  assert.equal(revoked.status, 401)
  assert.equal(await revoked.text(), '')
})
