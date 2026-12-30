import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createIngestor } from '@piteser/core'
import { createGitHubConnector, checkGitHub, ghApi, readGitHubSettings } from '@piteser/github'
import { EventStore } from '../apps/bot/src/store.ts'
import { readEvents } from '../apps/web/server/read.ts'
import { request } from '../apps/web/contract.ts'

test('GitHub requires explicit settings and valid repository slugs', () => {
  assert.equal(readGitHubSettings({ GITHUB_TOKEN: 'ignored', GH_TOKEN: 'ignored' }), undefined)
  assert.deepEqual(readGitHubSettings({ PITESER_GITHUB_REPOSITORIES: 'Team/Site, team/site' }), {
    repositories: ['team/site'],
    organizations: [],
  })
  for (const name of ['org', 'a/b/c', 'a/..', 'a/b,', 'a/b?x', 'a/b#x', 'https://github.com/a/b']) {
    assert.throws(
      () => readGitHubSettings({ PITESER_GITHUB_REPOSITORIES: name }),
      /PITESER_GITHUB_REPOSITORIES/,
    )
  }
})

test('gh api only sends GETs, handles nonzero 304 and retains rate limit headers', async () => {
  const responses = [
    { stdout: 'HTTP/2.0 200 OK\r\nETag: "item"\r\nSet-Cookie: never-export\r\n\r\n[]' },
    { stdout: 'HTTP/2.0 304 Not Modified\nETag: "item"\n\n', failed: true },
    { stdout: 'HTTP/2.0 429 Too Many Requests\nRetry-After: 60\n\nnever-export', failed: true },
  ]
  const get = ghApi(async (command, args) => {
    assert.equal(command, 'gh')
    assert.deepEqual(args.slice(0, 6), [
      'api',
      '--hostname',
      'github.com',
      '--method',
      'GET',
      '--include',
    ])
    assert.equal(args.at(-1), '/repos/team/site')
    if (responses.length === 2) assert.ok(args.includes('If-None-Match: "item"'))
    return responses.shift()!
  })
  const signal = new AbortController().signal
  const first = await get('/repos/team/site', signal)
  assert.deepEqual(await first.json(), [])
  assert.equal(first.headers.get('set-cookie'), null)
  assert.equal((await get('/repos/team/site', signal, first.headers.get('etag')!)).status, 304)
  const limited = await get('/repos/team/site', signal)
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '60')
  assert.equal(await limited.text(), '')
})

test('doctor rejects wrong repositories and CLI errors without exposing output', async () => {
  for (const get of [
    async () => Response.json({ id: 2, full_name: 'another/repo', default_branch: 'main' }),
    ghApi(async () => ({ stdout: 'never-export', failed: true })),
    ghApi(async () => ({ stdout: 'HTTP/2.0 200 OK\n\nnever-export', failed: true })),
  ]) {
    await assert.rejects(
      checkGitHub({ repositories: ['a/b'] }, get),
      (error: Error) =>
        error.message.startsWith('GitHub CLI verification failed') &&
        !error.message.includes('never-export'),
    )
  }
})

test('pre-GitHub journals remain readable and migrate without changing prior rows', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-upgrade-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const initial = new EventStore(directory)
  initial.appendLocal('manual', '1', 'original')
  initial.close()
  const db = new DatabaseSync(join(directory, 'events.sqlite'))
  db.exec('DROP TABLE checkpoints; ALTER TABLE events DROP COLUMN details')
  db.close()
  const read = (source: string) => readEvents(directory, request.parse({ source }), null)
  const old = read('all').messages
  assert.equal(old[0]?.text, 'original')
  assert.deepEqual(read('github').messages, [])
  const upgraded = new EventStore(directory)
  try {
    upgraded.checkpoints('github').write('1', 'team/repo', 'issues', { at: 42 })
    assert.equal(upgraded.checkpoints('slack').read('1', 'team/repo', 'issues'), undefined)
    assert.deepEqual(read('github').repositories, ['team/repo'])
    assert.deepEqual(read('all').messages, old)
    assert.equal(upgraded.appendLocal('manual', '1', 'changed'), 'duplicate')
  } finally {
    upgraded.close()
  }
})

test('two repositories on the same host keep separate event IDs, checkpoints and repository filters', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'piteser-repos-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new EventStore(directory)
  const repositories = ['org/web', 'org/api']
  const day = new Date().toISOString()
  const seen: string[] = []
  const complete = Promise.withResolvers<void>()
  const channel = createGitHubConnector(
    { repositories },
    {
      report: (message) => complete.reject(new Error(message)),
      get: async (path) => {
        const url = new URL(path, 'https://api.github.com')
        const name = url.pathname.split('/')[3]
        if (url.pathname === '/repos/org/' + name)
          return Response.json({
            id: name === 'web' ? 1 : 2,
            full_name: 'org/' + name,
            default_branch: 'main',
          })
        if (url.pathname.endsWith('/issues'))
          return Response.json(
            Array.from({ length: 31 }, (_, i) => ({
              id: i + 1,
              number: i + 1,
              title: 'Same title',
              state: 'open',
              labels: [],
              assignees: [],
              created_at: day,
              updated_at: day,
            })),
          )
        if (url.pathname.endsWith('/actions/runs')) return Response.json({ workflow_runs: [] })
        if (url.pathname.endsWith('/releases')) {
          seen.push(String(name))
          if (seen.length === 2) complete.resolve()
        }
        return Response.json([])
      },
    },
  )
  const cursor = store.checkpoints('github')
  const timeout = setTimeout(() => complete.reject(new Error('Missing poll')), 5000)
  try {
    await channel.start(createIngestor(store.append).ingest, cursor)
    await complete.promise
    assert.deepEqual(seen, ['web', 'api'])
    assert.ok(cursor.read('github.com', 'org/web', '1:issues'))
    assert.ok(cursor.read('github.com', 'org/api', '2:issues'))
    assert.equal(cursor.read('github.com', 'org/web', '2:issues'), undefined)
    const read = (repo: string, before?: number) =>
      readEvents(directory, request.parse({ source: 'github', repo, before }), null)
    const first = read('org/web')
    assert.deepEqual(first.repositories, ['org/api', 'org/web'])
    assert.ok(first.next)
    const rest = read('org/web', first.next)
    assert.equal(rest.messages.length, 1)
    const all = [...first.messages, ...rest.messages, ...read('org/api').messages]
    assert.equal(new Set(all.map((row) => row.eventId)).size, 61)
    assert.equal(all.filter((row) => row.channelId === 'org/web').length, 31)
  } finally {
    clearTimeout(timeout)
    await channel.stop()
    store.close()
  }
})

test('organization discovery reads every page, includes archived/private repositories and deduplicates manual entries', async () => {
  const settings = readGitHubSettings({
    PITESER_GITHUB_ORGANIZATIONS: 'Studio-Labs, Example-io, studio-labs',
    PITESER_GITHUB_REPOSITORIES: 'EXAMPLE-io/one',
  })!
  assert.deepEqual(settings.organizations, ['studio-labs', 'example-io'])
  for (const value of ['-bad', 'good,', 'other/org', 'a?type=all', '.', 'org name']) {
    assert.throws(
      () => readGitHubSettings({ PITESER_GITHUB_ORGANIZATIONS: value }),
      /PITESER_GITHUB_ORGANIZATIONS/,
    )
  }
  const calls: string[] = []
  const count = await checkGitHub(settings, async (path) => {
    const url = new URL(path, 'https://api.github.com')
    const org = url.pathname.split('/')[2]
    const page = url.searchParams.get('page')
    calls.push(url.pathname + '?' + page)
    assert.equal(url.searchParams.get('type'), 'all')
    const more = org === 'studio-labs' && page === '1'
    return Response.json(
      [
        {
          id: org === 'example-io' ? 3 : Number(page),
          full_name: org + '/' + (page === '1' ? 'one' : 'two'),
          private: true,
          archived: page === '2',
          default_branch: 'main',
        },
      ],
      { headers: more ? { link: '<https://example.org/never-follow>; rel="next"' } : {} },
    )
  })
  assert.equal(count, 3)
  assert.deepEqual(calls, [
    '/orgs/studio-labs/repos?1',
    '/orgs/studio-labs/repos?2',
    '/orgs/example-io/repos?1',
  ])
  for (const body of [[], [{ id: 7, full_name: 'other/unexpected', default_branch: 'main' }]]) {
    await assert.rejects(
      checkGitHub(settings, async () => Response.json(body)),
      /GitHub CLI verification failed/,
    )
  }
})
