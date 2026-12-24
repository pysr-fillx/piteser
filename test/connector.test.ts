import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { auth, env, identity, message, mention, settings } from '../demo/fixture.ts'
import { readSettings, checkInstallation, SetupError } from '@piteser/slack'
import { makeRouter, normalize, type Reply } from '../packages/slack/src/router.ts'
import { onMessage } from '@piteser/core'
import manifest from '../manifest.json' with { type: 'json' }

const scopes = ['app_mentions:read', 'chat:write', 'im:history']
const fakeAuth =
  (overrides = {}, granted = scopes) =>
  async () =>
    Response.json({ ...auth, ...overrides }, { headers: { 'x-oauth-scopes': granted.join(',') } })

test('manifest only enables DM and mention events with three bot scopes', () => {
  assert.deepEqual(manifest.oauth_config.scopes, { bot: scopes })
  assert.deepEqual(manifest.settings.event_subscriptions.bot_events, ['app_mention', 'message.im'])
  assert.equal(manifest.settings.socket_mode_enabled, true)
  assert.equal(manifest.features.app_home.messages_tab_read_only_enabled, false)
})

test('every setting is required and errors omit values', () => {
  assert.deepEqual(readSettings(env), settings)
  for (const key of Object.keys(env)) {
    for (const value of [undefined, '', '   ', 'bad-value']) {
      assert.throws(
        () => readSettings({ ...env, [key]: value }),
        (err: unknown) => err instanceof SetupError && err.message === `Check ${key} in .env.`,
      )
    }
  }
})

test('settings trim whitespace, drop unrelated values and stay immutable', () => {
  const parsed = readSettings({
    ...env,
    SLACK_BOT_TOKEN: '  ' + settings.botToken + '  ',
    OTHER: 'ignored',
  })
  assert.deepEqual(parsed, settings)
  assert.ok(Object.isFrozen(parsed))
})

test('auth.test records bot identity without exposing credentials', async () => {
  const checked = await checkInstallation(settings, fakeAuth())
  assert.equal(checked.scopesVerified, true)
  assert.equal(checked.botUserId, 'UBOT')
  assert.ok(!('botToken' in checked || 'appToken' in checked))
})

test('wrong team, non-bot, wrong app or missing permissions fail preflight', async () => {
  for (const fetch of [
    fakeAuth({ team_id: 'T2' }),
    fakeAuth({ bot_id: null }),
    fakeAuth({ app_id: 'A2' }),
    fakeAuth({}, ['chat:write']),
  ]) {
    await assert.rejects(checkInstallation(settings, fetch))
  }
})

test('rejects mismatched event identities and unsafe sender types', () => {
  for (const event of [
    { user: 'U2' },
    { user: 'UBOT' },
    { bot_id: 'BID' },
    { bot_profile: {} },
    { subtype: 'message_changed' },
    { subtype: 'message_deleted' },
    { hidden: true },
    { channel_type: 'channel' },
    { channel_type: 'mpim' },
    { type: 'app_mention', text: '<@U2> ping' },
  ]) {
    assert.equal(normalize(message(event), identity), undefined)
  }
  for (const override of [
    { type: 'other' },
    { team_id: 'T2' },
    { api_app_id: 'A2' },
    { event_id: '' },
    { authorizations: [] },
    { authorizations: [{ user_id: 'U2', is_bot: true }] },
  ]) {
    assert.equal(normalize(message({}, override), identity), undefined)
  }
})

test('malformed envelopes cannot reach the handler or supply a reply destination', async () => {
  const route = makeRouter(
    { ...identity, appVerified: true },
    () => assert.fail('unexpected command'),
    () => assert.fail('unexpected reply'),
  )
  for (const body of [
    null,
    'not an envelope',
    {},
    message({}, { event: null }),
    message({}, { event_id: 7 }),
    message({}, { authorizations: [null] }),
    message({}, { authorizations: 'invalid' }),
    message(
      {},
      { authorizations: [{ is_bot: true, user_id: identity.botUserId, team_id: 'TOTHER' }] },
    ),
    message({ text: 42 }),
    message({ text: '   ' }),
    message({ channel: { id: 'DDM' } }),
    message({ ts: 42 }),
    message({ thread_ts: '' }),
    message({ type: 'app_mention', text: '<@UBOT>' }),
  ]) {
    assert.equal(await route(body), 'ignored')
  }
})

test('matches a verified app even if the bot authorization entry is absent', () => {
  const verified = { ...identity, appVerified: true }
  assert.equal(normalize(message({}, { authorizations: [] }), verified)?.text, 'ping')
  assert.equal(
    normalize(message({}, { authorizations: [{ is_bot: true, user_id: 'U2' }] }), verified),
    undefined,
  )
})

test('handler gets only normalized input and no raw Slack payload', () => {
  assert.deepEqual(normalize(mention, identity), {
    kind: 'mention',
    id: 'Ev2',
    appId: 'ATEST',
    teamId: 'TTEST',
    channelId: 'CTEST',
    threadTs: mention.event.thread_ts,
    text: 'ping',
    userId: 'UOWNER',
  })
})

test('ignores unknown commands and returns fixed help text', async () => {
  const sent: Reply[] = []
  const route = makeRouter(identity, onMessage, (r) => {
    sent.push(r)
  })
  assert.equal(await route(message({ text: 'private note' })), 'ignored')
  assert.equal(await route(message({ text: 'help' }, { event_id: 'Ev2' })), 'sent')
  assert.equal(sent.length, 1)
  assert.ok(sent[0])
  assert.match(sent[0].text, /ping/)
  assert.equal(sent[0].thread_ts, message().event.ts)
})

test('deduplicates both in-flight and completed events', async () => {
  let posts = 0
  const route = makeRouter(identity, onMessage, () => {
    posts++
  })
  assert.deepEqual(await Promise.all([route(mention), route(mention)]), ['sent', 'duplicate'])
  assert.equal(await route(mention), 'duplicate')
  assert.equal(posts, 1)
})

test('the completed event cache evicts only after 1,000 distinct events', async () => {
  const route = makeRouter(identity, onMessage, () => {})
  const event = (index: number) => message({}, { event_id: 'Ev' + index })
  for (let index = 0; index < 1000; index++) assert.equal(await route(event(index)), 'sent')
  assert.equal(await route(event(0)), 'duplicate')
  assert.equal(await route(event(1000)), 'sent')
  assert.equal(await route(event(1)), 'duplicate')
  assert.equal(await route(event(0)), 'sent')
})

test('ambiguous send failure is logged safely and a new ping works', async () => {
  const logs: string[] = []
  let first = true
  const route = makeRouter(
    identity,
    onMessage,
    () => {
      if (first) {
        first = false
        throw new Error('sensitive value')
      }
    },
    (text) => logs.push(text),
  )
  assert.equal(await route(message()), 'failed')
  assert.equal(await route(message()), 'duplicate')
  assert.equal(await route(message({}, { event_id: 'Ev3' })), 'sent')
  assert.equal(logs.length, 1)
  assert.ok(!logs.join('').includes('sensitive value'))
})

test('full Bolt Socket Mode loop on localhost', () => {
  const output = execFileSync(process.execPath, ['demo/run.ts'], {
    encoding: 'utf8',
    timeout: 12000,
  })
  assert.match(output, /four acknowledgments/)
})
