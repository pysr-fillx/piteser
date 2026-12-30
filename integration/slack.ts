import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkInstallation, normalize } from '@piteser/slack'
import { auth, identity, mention, message, settings } from '../demo/fixture.ts'

test('the installation needs only inbound Slack scopes and must match the configured app and workspace', async () => {
  const check = (response: object, scopes = 'app_mentions:read,im:history') =>
    checkInstallation(settings, async () =>
      Response.json(response, { headers: { 'x-oauth-scopes': scopes } }),
    )
  assert.equal((await check(auth)).scopesVerified, true)
  await assert.rejects(check(auth, 'im:history'), /app_mentions:read/)
  await assert.rejects(check({ ...auth, team_id: 'TOTHER' }), /workspace/)
  await assert.rejects(check({ ...auth, app_id: 'AOTHER' }), /different app/)
  await assert.rejects(check({ ...auth, user_id: 'UOWNER' }), /human ID/)
})

test('owner DMs retain the original callback without private file URLs or tokens', () => {
  const file = {
    id: 'FFILE',
    mode: 'hosted',
    user: 'UOWNER',
    name: 'note.txt',
    size: 3,
    mimetype: 'text/plain',
    url_private: 'https://example.invalid/private',
    url_private_download: 'https://example.invalid/private/download',
  }
  const body = message(
    {
      subtype: 'file_share',
      files: [file, { ...file, user: 'UOTHER' }, { ...file, is_external: true }],
      text: '  approve this\n',
      blocks: [{ type: 'rich_text', elements: [] }],
      ts: '1731000000.009999',
    },
    { token: 'private-token' },
  )
  const raw = JSON.parse(JSON.stringify(body))
  delete raw.token
  for (const entry of raw.event.files) {
    delete entry.url_private
    delete entry.url_private_download
  }
  assert.deepEqual(normalize(body, identity), {
    source: 'slack',
    raw,
    accountId: 'TTEST:ATEST',
    eventId: 'Ev1',
    kind: 'dm',
    channelId: 'DDM',
    senderKind: 'owner',
    senderId: 'UOWNER',
    threadId: '1731000000.009999',
    messageId: '1731000000.009999',
    occurredAt: 1731000000009,
    text: body.event.text,
    attachments: [{ ref: 'FFILE', name: 'note.txt', size: 3, type: 'text/plain' }],
  })
  assert.equal(file.url_private, 'https://example.invalid/private')
  const only = normalize(message({ text: '', files: [file] }), identity)
  assert.ok(typeof only === 'object')
  assert.equal(only.attachments.length, 1)
})

test('Slack rejects wrong workspaces, app identities, senders, edits, and unrelated channels', () => {
  const tagged = (fields: object) => ({ ...mention, event: { ...mention.event, ...fields } })
  for (const body of [
    message({ user: 'UOTHER' }),
    message({ user: 'UBOT' }),
    message({ channel: 'COTHER' }),
    message({ team: 'TOTHER' }),
    message({ bot_id: 'BOTHER' }),
    message({ hidden: true }),
    message({ subtype: 'message_changed' }),
    message({ edited: {} }),
    message({}, { authorizations: [] }),
    message({}, { api_app_id: 'AOTHER' }),
    message({}, { team_id: 'TOTHER' }),
    message({}, { authorizations: [{ is_bot: true, user_id: 'UOTHER' }] }),
    tagged({ user: 'UBOT' }),
    tagged({ user: 'UOTHER', bot_id: 'BBOT' }),
    tagged({ channel_type: 'im' }),
    tagged({ channel: 'DDM' }),
    tagged({ text: '<@UOTHER> ping' }),
    tagged({ user_team: 'TOTHER' }),
    tagged({ user: 'UOTHER', bot_profile: { id: 'BOTHER', app_id: 'ATEST' } }),
    tagged({ user: 'UOTHER', bot_id: 'BONE', bot_profile: { id: 'BTWO' } }),
    tagged({ user: 'UOTHER', source_team: 'TOTHER' }),
  ])
    assert.equal(normalize(body, identity), 'ignored')
})

test('explicit mentions from teammates and other bots keep the actual message and thread', () => {
  const text = 'Please check <@UBOT> in this thread'
  const body = { ...mention, event: { ...mention.event, user: 'UTEAM', text } }
  const teammate = normalize(body, identity)
  assert.ok(typeof teammate === 'object')
  assert.equal(teammate.senderKind, 'human')
  assert.equal(teammate.senderId, 'UTEAM')
  assert.equal(teammate.text, text)
  assert.equal(teammate.threadId, mention.event.thread_ts)
  const bot = normalize(
    { ...body, event: { ...body.event, user: undefined, bot_id: 'BOTHER' } },
    identity,
  )
  assert.ok(typeof bot === 'object')
  assert.equal(bot.senderKind, 'bot')
  assert.equal(bot.senderId, 'BOTHER')
})

test('file-only Slack deliveries retain incomplete metadata only for hosted files from the sender', () => {
  const file = {
    id: 'FOWNER',
    user: 'UOWNER',
    mode: 'hosted',
    name: null,
    url_private_download: 'https://example.invalid/private',
  }
  const result = normalize(
    message({
      text: '',
      subtype: 'file_share',
      files: [
        file,
        { ...file, id: 'FEMPTY', size: 0 },
        { ...file, mode: 'external' },
        { ...file, is_external: true },
        { ...file, user: 'UOTHER' },
        { ...file, user: undefined },
      ],
    }),
    identity,
  )
  assert.ok(typeof result === 'object')
  assert.deepEqual(result.attachments, [{ ref: 'FOWNER' }, { ref: 'FEMPTY', size: 0 }])
})

test('malformed Slack payloads are distinct from unrelated events', () => {
  for (const body of [
    {},
    message({}, { event_id: '' }),
    message({ ts: 'yesterday' }),
    message({ user: undefined }),
    message({ files: 'not an array' }),
  ])
    assert.equal(normalize(body, identity), 'invalid')

  assert.equal(normalize(message({}, { event: { type: 'reaction_added' } }), identity), 'ignored')
  assert.equal(
    normalize(message({}, { event: { type: 'message', subtype: 'message_deleted' } }), identity),
    'ignored',
  )
})
