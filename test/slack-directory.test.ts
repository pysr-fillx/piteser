import assert from 'node:assert/strict'
import { test } from 'node:test'
import { onMessage, type SlackMentionTransport } from '@piteser/core'
import { createSlackConnector, type SlackFetch } from '@piteser/slack'
import { auth, settings } from '../demo/fixture.ts'
import { slackDirectory } from '../packages/slack/src/directory.ts'

const access = { people: true, channels: true }
const person = { id: 'UMIRA', team_id: settings.teamId, name: 'mira' }

async function transport(extra: string, fetchImpl: SlackFetch) {
  let lookup: SlackMentionTransport['lookupLabel']
  await createSlackConnector(settings, onMessage, {
    onMentionTransport(bound) {
      lookup = bound.lookupLabel
    },
    fetchImpl: async (url, init) => {
      if (!String(url).endsWith('/auth.test')) return fetchImpl(url, init)
      return Response.json(auth, {
        headers: { 'x-oauth-scopes': 'app_mentions:read,chat:write,im:history' + extra },
      })
    },
  })
  assert.ok(lookup)
  return lookup
}

test('the verified transport reads only display labels for users, bot senders and channels', async () => {
  const calls: string[] = []
  const replies = [
    {
      user: {
        ...person,
        profile: { display_name: '  Mira   K  ', real_name: 'Private', email: 'private' },
      },
    },
    { user: { ...person, id: 'WBOT', profile: { display_name: '', real_name: 'Assistant' } } },
    { user: { ...person, id: 'UHANDLE' } },
    { bot: { id: 'BBOT', name: 'Report Bot' } },
    { channel: { id: 'CWORK', context_team_id: settings.teamId, name: 'work' } },
    { channel: { id: 'GGROUP', name: 'group' } },
  ]
  const lookup = await transport(',users:read,channels:read,groups:read', async (input, init) => {
    calls.push(String(input))
    assert.equal(init?.method, 'GET')
    assert.equal(init.redirect, 'error')
    assert.equal(init.body, undefined)
    assert.equal(init.headers?.authorization, 'Bearer ' + settings.botToken)
    assert.ok(init.signal)
    return Response.json({ ok: true, ...replies.shift() })
  })
  const ids = ['UMIRA', 'WBOT', 'UHANDLE', 'BBOT', 'CWORK', 'GGROUP']
  const expected = ['Mira K', 'Assistant', 'mira', 'Report Bot', 'work', 'group']
  for (const [index, id] of ids.entries()) {
    assert.deepEqual(await Promise.all([lookup(id), lookup(id)]), [
      expected[index],
      expected[index],
    ])
    assert.equal(await lookup(id), expected[index])
  }
  assert.deepEqual(calls, [
    'https://slack.com/api/users.info?user=UMIRA',
    'https://slack.com/api/users.info?user=WBOT',
    'https://slack.com/api/users.info?user=UHANDLE',
    'https://slack.com/api/bots.info?bot=BBOT',
    'https://slack.com/api/conversations.info?channel=CWORK',
    'https://slack.com/api/conversations.info?channel=GGROUP',
  ])
})

test('invalid IDs and missing optional permissions never trigger a request', async () => {
  let calls = 0
  const count = async () => {
    calls++
    return Response.json({ ok: false })
  }
  const none = await transport('', count)
  const people = await transport(',users:read', count)
  const channels = await transport(',channels:read', count)
  for (const id of ['DDM', 'B', 'not-an-id', 'U123&user=U456', 'C/OTHER', 'W'.repeat(65)]) {
    assert.equal(await people(id), undefined)
    assert.equal(await channels(id), undefined)
  }
  for (const id of ['UMIRA', 'BAPP', 'CWORK']) assert.equal(await none(id), undefined)
  assert.equal(await people('CWORK'), undefined)
  assert.equal(await channels('UMIRA'), undefined)
  assert.equal(calls, 0)
})

test('wrong IDs, foreign workspaces and unavailable names fall back without exposing profiles or errors', async () => {
  for (const [id, response] of [
    ['UMIRA', { user: { ...person, id: 'UOTHER' } }],
    ['UMIRA', { user: { ...person, team_id: 'TOTHER' } }],
    ['UMIRA', { user: { ...person, profile: { team: 'TOTHER' } } }],
    ['UMIRA', { user: { ...person, deleted: true } }],
    ['UMIRA', { user: { ...person, name: '<@UOTHER>' } }],
    ['BBOT', { bot: { id: 'BBOT', team_id: 'TOTHER', name: 'foreign' } }],
    ['CWORK', { channel: { id: 'CWORK', context_team_id: 'TOTHER', name: 'foreign' } }],
    ['GGROUP', { channel: { id: 'GOTHER', name: 'foreign' } }],
    ['UMIRA', { ok: false, error: 'missing_scope', user: person }],
    ['UMIRA', new Response('not json')],
    ['UMIRA', new Error('sensitive detail')],
  ] as const) {
    let calls = 0
    const lookup = slackDirectory(
      settings,
      access,
      async () => {
        calls++
        if (response instanceof Error) throw response
        return response instanceof Response ? response : Response.json({ ok: true, ...response })
      },
      new AbortController().signal,
    )
    assert.equal(await lookup(id), undefined)
    assert.equal(await lookup(id), undefined)
    assert.equal(calls, 1)
  }
})

test('rate limiting pauses that method and stopping cancels further lookups', async () => {
  const stop = new AbortController()
  let calls = 0
  const lookup = slackDirectory(
    settings,
    access,
    async () => {
      if (++calls === 1)
        return new Response(null, { status: 429, headers: { 'retry-after': '90' } })
      return Response.json({ ok: true, channel: { id: 'CWORK', name: 'work' } })
    },
    stop.signal,
  )
  assert.equal(await lookup('UMIRA'), undefined)
  assert.equal(await lookup('WOTHER'), undefined)
  assert.equal(await lookup('CWORK'), 'work')
  stop.abort()
  assert.equal(await lookup('COTHER'), undefined)
  assert.equal(await lookup('CWORK'), undefined)
  assert.equal(calls, 2)
})

test('a burst is bounded and duplicate callers share the queue', async () => {
  const gate = Promise.withResolvers<void>()
  let calls = 0
  const lookup = slackDirectory(
    settings,
    access,
    async (url) => {
      calls++
      await gate.promise
      const id = new URL(url).searchParams.get('user')
      return Response.json({ ok: true, user: { ...person, id } })
    },
    new AbortController().signal,
  )
  const burst = Array.from({ length: 100 }, (_, i) => lookup('U' + i))
  const duplicate = lookup('U20')
  assert.equal(calls, 4)
  gate.resolve()
  assert.equal(await duplicate, 'mira')
  const labels = await Promise.all(burst)
  assert.equal(calls, 32)
  assert.equal(labels.filter(Boolean).length, 32)
})
