import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SetupError } from '@piteser/core'
import { checkNotion, readNotionSettings } from '@piteser/notion'
import { client } from '../packages/notion/src/client.ts'

const id = '2d253741-b0cd-4703-9d68-f666100af0b8'
const token = 'ntn_never-export'

test('Notion is opt-in and requires both a private token and explicit UUIDs', () => {
  assert.equal(readNotionSettings({}), undefined)
  assert.equal(readNotionSettings({ PITESER_NOTION_PAGES: ' ' }), undefined)
  assert.deepEqual(
    readNotionSettings({
      PITESER_NOTION_TOKEN: token,
      PITESER_NOTION_DATABASES: ' ' + id.replaceAll('-', '') + ', ' + id.toUpperCase(),
    }),
    { token, databases: [id], pages: [] },
  )
  for (const env of [
    { PITESER_NOTION_TOKEN: token },
    { PITESER_NOTION_PAGES: id },
    { PITESER_NOTION_TOKEN: token + '\nother', PITESER_NOTION_PAGES: id },
    { PITESER_NOTION_TOKEN: token, PITESER_NOTION_DATABASES: '*' },
    { PITESER_NOTION_TOKEN: token, PITESER_NOTION_PAGES: id + ',' },
    { PITESER_NOTION_TOKEN: token, PITESER_NOTION_PAGES: 'https://example.org/' + id },
  ]) {
    assert.throws(
      () => readNotionSettings(env),
      (error) => error instanceof SetupError && !/never-export|example.org/.test(error.message),
    )
  }
})

test('doctor excludes response content and rejects the wrong connection or target', async () => {
  const settings = { token, databases: [id], pages: [] }
  const failure = (error: unknown) =>
    error instanceof SetupError && !/never-export/.test(error.message)
  await assert.rejects(
    checkNotion(settings, async () => new Response('never-export', { status: 401 })),
    failure,
  )
  await assert.rejects(
    checkNotion(settings, async () => Response.json({ object: 'user', type: 'person', id })),
    failure,
  )
  await assert.rejects(
    checkNotion(settings, async (url) =>
      typeof url === 'string' && url.endsWith('/users/me')
        ? Response.json({ object: 'user', type: 'bot', id })
        : Response.json({
            object: 'database',
            id: '1b253741-b0cd-4703-9d68-f666100af0b8',
            in_trash: false,
            title: [{ plain_text: 'never-export' }],
            data_sources: [{ id, name: 'never-export' }],
          }),
    ),
    failure,
  )
})

test('a capped query restarts at the last edit and a missing cursor cannot finish a scan', async () => {
  const edited = '2026-12-30T12:00:00.000Z'
  const row = {
    object: 'page',
    id,
    parent: { type: 'data_source_id', data_source_id: id },
    in_trash: false,
    last_edited_time: edited,
  }
  const calls: unknown[] = []
  const api = client(
    token,
    async (_, options) => {
      if (typeof options?.body !== 'string') throw new Error('Expected a JSON query')
      const body = JSON.parse(options.body)
      calls.push(body.filter)
      const capped = calls.length === 1
      return Response.json({
        object: 'list',
        has_more: false,
        next_cursor: null,
        results: capped ? [row] : [],
        request_status: { type: capped ? 'incomplete' : 'complete' },
      })
    },
    new AbortController().signal,
  )
  const rows = api.rows(id, 0)
  assert.equal((await rows.next()).value?.id, id)
  assert.equal((await rows.next()).done, true)
  assert.deepEqual(calls, [
    undefined,
    { timestamp: 'last_edited_time', last_edited_time: { on_or_after: edited } },
  ])
  const invalid = client(
    token,
    async () =>
      Response.json({
        object: 'list',
        results: [],
        has_more: true,
        next_cursor: null,
      }),
    new AbortController().signal,
  )
  await assert.rejects(invalid.rows(id, 0).next(), /Incomplete Notion pagination/)
})
