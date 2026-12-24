import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { auth, identity, message, mention, settings } from '../demo/fixture.js'
import { readSettings, checkInstallation } from '@piteser/slack'
import { makeRouter, normalize } from '../packages/slack/src/router.js'
import { onMessage } from '@piteser/core'
import manifest from '../manifest.json' with { type: 'json' }

const env = {
  SLACK_APP_ID: settings.appId, SLACK_OWNER_ID: settings.ownerId, SLACK_TEAM_ID: settings.teamId,
  SLACK_APP_TOKEN: settings.appToken, SLACK_BOT_TOKEN: settings.botToken
}
const scopes = ['app_mentions:read', 'chat:write', 'im:history']
const fakeAuth = (overrides = {}, granted = scopes) => async () => Response.json(
  { ...auth, ...overrides }, { headers: { 'x-oauth-scopes': granted.join(',') } }
)

test('manifest only enables DM and mention events with three bot scopes', () => {
  assert.deepEqual(manifest.oauth_config.scopes, { bot: scopes })
  assert.deepEqual(manifest.settings.event_subscriptions.bot_events, ['app_mention', 'message.im'])
  assert.equal(manifest.settings.socket_mode_enabled, true)
  assert.equal(manifest.features.app_home.messages_tab_read_only_enabled, false)
})
test('every setting is required and errors omit values', () => {
  assert.deepEqual(readSettings(env), settings)
  for (const key of Object.keys(env)) {
    assert.throws(() => readSettings({ ...env, [key]: 'bad-value' }),
      err => err.message.includes(key) && !err.message.includes('bad-value'))
  }
})
test('auth.test records bot identity without exposing credentials', async () => {
  const checked = await checkInstallation(settings, fakeAuth())
  assert.equal(checked.scopesVerified, true)
  assert.equal(checked.botUserId, 'UBOT')
  assert.ok(!('botToken' in checked || 'appToken' in checked))
})
test('wrong team, non-bot, wrong app or missing permissions fail preflight', async () => {
  for (const fetch of [fakeAuth({team_id:'T2'}), fakeAuth({bot_id:null}),
    fakeAuth({app_id:'A2'}), fakeAuth({}, ['chat:write'])]) {
    await assert.rejects(checkInstallation(settings, fetch))
  }
})
test('rejects mismatched event identities and unsafe sender types', () => {
  for (const event of [{user:'U2'}, {user:'UBOT'}, {bot_id:'BID'}, {bot_profile:{}},
    {subtype:'message_changed'}, {subtype:'message_deleted'}, {hidden:true},
    {channel_type:'channel'}, {channel_type:'mpim'}, {type:'app_mention',text:'<@U2> ping'}]) {
    assert.equal(normalize(message(event), identity), undefined)
  }
  for (const override of [{type:'other'}, {team_id:'T2'}, {api_app_id:'A2'}, {event_id:''},
    {authorizations:[]}, {authorizations:[{user_id:'U2',is_bot:true}]}]) {
    assert.equal(normalize(message({}, override), identity), undefined)
  }
})
test('matches a verified app even if the bot authorization entry is absent', () => {
  const verified = { ...identity, appVerified:true }
  assert.equal(normalize(message({}, {authorizations:[]}), verified).text, 'ping')
  assert.equal(normalize(message({}, {authorizations:[{is_bot:true,user_id:'U2'}]}), verified), undefined)
})
test('handler gets only normalized input and no raw Slack payload', () => {
  assert.deepEqual(normalize(mention, identity), {
    kind:'mention', id:'Ev2', appId:'ATEST', teamId:'TTEST', channelId:'CTEST',
    threadTs:mention.event.thread_ts, text:'ping', userId:'UOWNER'
  })
})
test('ignores unknown commands and returns fixed help text', async () => {
  const sent = []
  const route = makeRouter(identity, onMessage, r => sent.push(r))
  assert.equal(await route(message({text:'private note'})), 'ignored')
  assert.equal(await route(message({text:'help'}, {event_id:'Ev2'})), 'sent')
  assert.equal(sent.length, 1)
  assert.match(sent[0].text, /ping/)
  assert.equal(sent[0].thread_ts, message().event.ts)
})
test('deduplicates both in-flight and completed events', async () => {
  let posts = 0
  const route = makeRouter(identity, onMessage, () => { posts++ })
  assert.deepEqual(await Promise.all([route(mention),route(mention)]), ['sent','duplicate'])
  assert.equal(await route(mention), 'duplicate')
  assert.equal(posts, 1)
})
test('ambiguous send failure is logged safely and a new ping works', async () => {
  const logs = []
  let first = true
  const route = makeRouter(identity, onMessage, () => {
    if (first) { first = false; throw new Error('sensitive value') }
  }, text => logs.push(text))
  assert.equal(await route(message()), 'failed')
  assert.equal(await route(message()), 'duplicate')
  assert.equal(await route(message({}, {event_id:'Ev3'})), 'sent')
  assert.equal(logs.length, 1)
  assert.ok(!logs.join('').includes('sensitive value'))
})
test('full Bolt Socket Mode loop on localhost', () => {
  const output = execFileSync(process.execPath, ['demo/run.js'], { encoding: 'utf8', timeout: 12000 })
  assert.match(output, /four acknowledgments/)
})
