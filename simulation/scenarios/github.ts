import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createIngestor } from '@piteser/core'
import { createGitHubConnector, type GitHubGet } from '@piteser/github'
import { EventStore } from '../../apps/bot/src/store.ts'
import { snapshot } from '../../apps/web/contract.ts'
import { messagesApi } from '../../apps/web/server/app.ts'
import { scenario } from '../harness.ts'

export default scenario('github', async (sim) => {
  const settings = { repositories: ['team/site'] }
  const origin = 'http://127.0.0.1:4173'
  const app = messagesApi(sim.directory)
  const headers = { 'x-piteser': 'messages' }
  async function read(query = '', source = 'github') {
    const response = await app.request(origin + '/api/' + source + query, { headers })
    assert.equal(response.status, 200)
    const data = snapshot.parse(await response.json())
    assert.doesNotMatch(JSON.stringify(data), /never-export|authorization|PRIVATE KEY/)
    sim.step('journal', data)
    return data
  }
  const start = sim.now()
  const time = (offset = 0) => new Date(start + offset).toISOString().replace('.000', '')
  const actor = { login: 'maya', type: 'User', email: 'never-export' }
  const sha = 'a'.repeat(40)
  const next = 'b'.repeat(40)
  const issue = {
    id: 3,
    number: 3,
    title: 'Preserve filters',
    state: 'open',
    user: actor,
    labels: [{ name: 'bug' }],
    assignees: [actor],
    body: 'Reloading loses the selection.',
    created_at: time(),
    updated_at: time(),
    url: 'never-export',
  }
  const pull = {
    ...issue,
    id: 4,
    number: 4,
    title: 'Save filters',
    merged_at: null,
    head: { ref: 'fix', sha },
    base: { ref: 'main' },
  }
  const run = {
    id: 6,
    actor,
    name: 'Tests',
    path: 'ci.yml',
    head_sha: sha,
    head_branch: 'main',
    run_attempt: 1,
    status: 'in_progress',
    conclusion: null,
    updated_at: time(),
    created_at: time(),
  }
  const deployment = {
    id: 7,
    creator: actor,
    ref: 'main',
    environment: 'staging',
    sha,
    updated_at: time(),
    created_at: time(),
    payload: 'never-export',
  }
  const comment = { id: 8, user: actor, body: 'Looks good', updated_at: time() }
  const repo = 'https://api.github.com/repos/team/site'
  let stage: 'initial' | 'repeat' | 'interrupted' | 'restart' | 'limited' | 'hanging' = 'initial'
  let aborted = false
  const reports: string[] = []
  const requests: string[] = []
  const since: (string | null)[] = []
  const get: GitHubGet = async (endpoint, signal, etag) => {
    const url = new URL(endpoint, 'https://api.github.com')
    const path = url.pathname.replace('/repos/team/site/', '')
    requests.push(path)
    sim.step('request', url.pathname + url.search)
    assert.equal(url.origin, 'https://api.github.com')
    const changed = stage === 'interrupted' || stage === 'restart'
    switch (path) {
      case '/repos/team/site':
        return Response.json({ id: 9, full_name: 'Team/Site', default_branch: 'main' })
      case 'issues':
        if (stage === 'hanging') {
          return new Promise((_, reject) =>
            signal.addEventListener('abort', () => {
              aborted = true
              reject(new Error('never-export'))
            }),
          )
        }
        if (stage === 'limited')
          return new Response('never-export', { status: 429, headers: { 'retry-after': '3600' } })
        if (url.searchParams.get('page') === '2') {
          if (stage === 'interrupted') return new Response('never-export', { status: 502 })
          return Response.json([{ ...issue, id: 2, number: 2, state: 'closed' }])
        }
        since.push(url.searchParams.get('since'))
        return Response.json(
          [
            changed ? { ...issue, updated_at: time(170_000), labels: [{ name: 'urgent' }] } : issue,
            { ...pull, pull_request: { url: 'never-export' } },
          ],
          { headers: { link: '<https://example.org/never-export>; rel="next"' } },
        )
      case 'issues/events':
        return Response.json(
          changed
            ? [
                {
                  id: 50,
                  actor,
                  event: 'labeled',
                  issue,
                  label: { name: 'urgent' },
                  created_at: time(170_000),
                },
                {
                  id: 51,
                  actor,
                  event: 'assigned',
                  issue,
                  assignee: actor,
                  created_at: time(170_000),
                },
              ]
            : [],
        )
      case 'pulls':
        return Response.json([
          changed
            ? { ...pull, updated_at: time(170_000), state: 'closed', merged_at: time(170_000) }
            : pull,
        ])
      case 'pulls/4/reviews':
        return Response.json([
          { id: 5, state: 'APPROVED', submitted_at: time(), user: actor, commit_id: sha },
          { id: 55, state: 'PENDING', user: actor, body: 'never-export' },
        ])
      case 'issues/comments':
        return Response.json([{ ...comment, issue_url: repo + '/issues/3' }])
      case 'pulls/comments':
        return Response.json([
          {
            ...comment,
            path: 'app.ts',
            pull_request_url: repo + '/pulls/4',
            commit_id: sha,
            diff_hunk: 'never-export',
          },
        ])
      case 'branches': {
        if (stage === 'repeat') {
          assert.equal(etag, '"head"')
          return new Response(null, { status: 304 })
        }
        return Response.json(
          [
            { name: 'main', commit: { sha: changed ? next : sha } },
            ...(changed ? [{ name: 'topic', commit: { sha: next } }] : []),
          ],
          { headers: { etag: '"head"' } },
        )
      }
      case 'commits':
        return Response.json([
          {
            sha: changed ? next : sha,
            author: actor,
            commit: {
              message: 'Keep selection',
              committer: { date: changed ? time(170_000) : time() },
            },
            files: ['never-export'],
          },
          ...(changed && !url.searchParams.has('since')
            ? ['c'.repeat(40), sha, 'd'.repeat(40)].map((hash) => ({
                sha: hash,
                author: actor,
                commit: { message: 'Prepared offline', committer: { date: time(-120_000) } },
              }))
            : []),
        ])
      case 'tags':
        return Response.json(changed ? [] : [{ name: 'v1', commit: { sha } }])
      case 'actions/runs':
        return Response.json({ workflow_runs: changed ? [] : [run] })
      case 'actions/runs/6':
        return Response.json({
          ...run,
          status: 'completed',
          conclusion: 'failure',
          updated_at: time(170_000),
        })
      case 'deployments':
        return Response.json(changed ? [] : [deployment])
      case 'deployments/7':
        return Response.json(deployment)
      case 'deployments/7/statuses':
        return Response.json([
          { id: 10, creator: actor, created_at: time(), state: 'queued' },
          ...(changed
            ? [{ id: 11, creator: actor, created_at: time(170_000), state: 'success' }]
            : []),
        ])
      case 'releases':
        return Response.json([
          {
            id: 1,
            author: actor,
            name: 'First release',
            tag_name: 'v1',
            published_at: time(),
            draft: false,
            prerelease: false,
          },
          {
            id: 2,
            author: actor,
            name: 'never-export',
            tag_name: 'v2',
            published_at: null,
            draft: true,
            prerelease: false,
          },
        ])
      default:
        throw new Error('Unexpected request ' + path)
    }
  }

  function open() {
    const store = new EventStore(sim.directory)
    const cursor = store.checkpoints('github')
    const sink = createIngestor(store.append)
    const channel = createGitHubConnector(settings, {
      get,
      report: (line) => reports.push(line),
    })
    return {
      start: () => channel.start(sink.ingest, cursor),
      checkpoint: (key: string) => cursor.read('github.com', 'Team/Site', '9:' + key),
      async close() {
        await channel.stop()
        sim.step('counts', sink.counts)
        store.close()
      },
    }
  }
  const first = open()
  try {
    await first.start()
    await sim.advance(0)
    assert.deepEqual(reports, [])
    const initial = await read()
    assert.equal(since[0], time(-86_400_000))
    assert.deepEqual(initial.repositories, ['Team/Site'])
    assert.deepEqual(initial.messages.map((row) => row.kind).sort(), [
      'comment',
      'comment',
      'commit',
      'deployment',
      'deployment',
      'issue',
      'issue',
      'pull_request',
      'release',
      'review',
      'workflow',
    ])
    assert.equal((await read('?kind=issue&q=bug')).messages.length, 2)
    assert.equal((await read('?repo=team%2Fsite&q=%234')).messages.length, 3)
    assert.equal((await read('?repo=team%2Fother')).messages.length, 0)
    assert.equal((await read('?kind=commit&q=aaaa', 'all')).messages.length, 1)
    for (const query of [
      'slack?repo=team%2Fsite',
      'github?repo=..%2Fsite',
      'github?group=conversation',
      'github?kind=dm',
    ])
      assert.equal((await app.request(origin + '/api/' + query, { headers })).status, 400)
    stage = 'repeat'
    await sim.advance(90_000)
    assert.deepEqual(reports, [])
    assert.deepEqual((await read()).messages, initial.messages)
    const issueCheckpoint = first.checkpoint('issues')
    const runCheckpoint = first.checkpoint('workflows')
    const db = new DatabaseSync(join(sim.directory, 'events.sqlite'))
    try {
      db.exec(
        "CREATE TRIGGER fail BEFORE INSERT ON events WHEN NEW.kind='workflow' BEGIN SELECT RAISE(ABORT,'never-export'); END",
      )
      stage = 'interrupted'
      await sim.advance(90_000)
      assert.equal(reports.length, 2)
      assert.deepEqual(first.checkpoint('issues'), issueCheckpoint)
      assert.deepEqual(first.checkpoint('workflows'), runCheckpoint)
      assert.deepEqual(first.checkpoint('deployments'), { at: sim.now(), pending: [] })
      const last = requests.length
      await sim.advance(90_000)
      assert.equal(requests.slice(last).includes('issues'), false)
      assert.ok(requests.slice(last).includes('pulls'))
      assert.deepEqual(first.checkpoint('issues'), issueCheckpoint)
      db.exec('DROP TRIGGER fail')
    } finally {
      db.close()
    }
  } finally {
    await first.close()
  }

  stage = 'restart'
  await sim.advance(600_000)
  const second = open()
  try {
    await second.start()
    await sim.advance(0)
    assert.equal(since[2], since[3])
    assert.equal(since[3], time(-30_000))
    assert.equal(reports.length, 2)
    const recovered = (await read()).messages
    assert.equal(recovered.filter((row) => row.github?.action === 'merged').length, 1)
    assert.equal(recovered.filter((row) => row.github?.action === 'failure').length, 1)
    assert.equal(recovered.filter((row) => row.github?.action === 'success').length, 1)
    assert.equal(recovered.filter((row) => row.kind === 'branch').length, 1)
    assert.equal(recovered.filter((row) => row.kind === 'tag').length, 1)
    assert.equal(recovered.filter((row) => row.kind === 'issue').length, 5)
    assert.deepEqual(
      recovered.find((row) => row.github?.action === 'assigned')?.github?.assignees,
      ['maya'],
    )
    assert.deepEqual(recovered.find((row) => row.github?.action === 'labeled')?.github?.labels, [
      'urgent',
    ])
    assert.equal(recovered.filter((row) => row.kind === 'commit').length, 4)
    assert.deepEqual(
      recovered.filter((row) => row.text === 'Prepared offline').map((row) => row.messageId),
      ['c'.repeat(40)],
    )
    assert.equal(new Set(recovered.map((row) => row.eventId)).size, recovered.length)
    assert.deepEqual(second.checkpoint('workflows'), { at: sim.now(), pending: [] })
    stage = 'limited'
    await sim.advance(90_000)
    assert.equal(reports.length, 3)
    assert.equal(requests.at(-1), 'issues')
    const calls = requests.length
    await sim.advance(3_599_999)
    assert.equal(requests.length, calls)
    stage = 'hanging'
    await sim.advance(1)
    assert.equal(requests.at(-1), 'issues')
  } finally {
    await second.close()
  }
  assert.equal(aborted, true)
  assert.doesNotMatch(JSON.stringify(reports), /never-export|PRIVATE KEY/)
  sim.step('failures', reports)
})
