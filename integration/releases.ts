import assert from 'node:assert/strict'
import { test } from 'node:test'
import { github, verifiedRelease } from '@piteser/agent/releases'
import { fixture, other, published, sha } from './fixtures/releases.ts'

const signal = new AbortController().signal
test('both production jobs are required for CashMine and the verified deploy for FillX', async () => {
  for (const key of ['cashmine', 'fillx'] as const) {
    const f = fixture(key)
    f.ref.object = { type: 'tag', sha: other }
    assert.deepEqual(await verifiedRelease(key, f.read, 0), {
      id: 123,
      tag: f.tag,
      sha,
      body: f.release.body,
    })
    assert.ok(f.requests.includes('git/tags/' + other))
    assert.equal(await verifiedRelease(key, f.read, Date.parse(published)), undefined)
    f.ref.object = { type: 'commit', sha: other }
    assert.equal(await verifiedRelease(key, f.read, 0), undefined)
    for (const change of [
      { event: 'push' },
      { event: 'workflow_dispatch' },
      { head_branch: 'main' },
      { head_sha: other },
      { workflow_id: 9 },
      { path: '.github/workflows/deploy-staging.yml' },
      { head_repository: { ...f.runs[0]!.repository, id: 1 } },
      { repository: { ...f.runs[0]!.repository, full_name: 'fork/private' } },
      { status: 'in_progress' },
      { conclusion: 'failure' },
      { conclusion: 'skipped' },
      { run_attempt: 3 },
    ]) {
      const copy = fixture(key)
      Object.assign(copy.runs[0]!, change)
      assert.equal(await verifiedRelease(key, copy.read, 0), undefined, JSON.stringify(change))
    }
    for (const change of [
      { draft: true },
      { prerelease: true },
      { tag_name: 'v1.2.3' },
      { published_at: null },
      { published_at: '2026-12-30T10:00:02Z' },
    ]) {
      const copy = fixture(key)
      Object.assign(copy.release, change)
      assert.equal(await verifiedRelease(key, copy.read, 0), undefined)
    }
    for (const change of [
      { name: 'record-noop' },
      { conclusion: 'skipped' },
      { run_attempt: 1 },
      { run_id: 999 },
      { head_sha: other },
      { steps: [] },
    ]) {
      const copy = fixture(key)
      Object.assign(copy.jobs[0]!, change)
      assert.equal(await verifiedRelease(key, copy.read, 0), undefined)
    }
    for (let i = 0; i < f.jobs.length; i++) {
      const copy = fixture(key)
      copy.jobs[i]!.steps[0]!.conclusion = 'skipped'
      assert.equal(await verifiedRelease(key, copy.read, 0), undefined)
    }
  }
})

test('no stale fallback on newer failed or partial deployments, split versions or missing jobs', async () => {
  const f = fixture()
  f.runs.push({
    ...f.runs[0]!,
    id: 30,
    head_branch: 'v2026.12.29.3',
    created_at: '2026-12-29T10:30:00Z',
    conclusion: 'failure',
  })
  assert.equal(await verifiedRelease('cashmine', f.read, 0), undefined)
  f.runs.pop()
  f.runs[1]!.head_sha = other
  assert.equal(await verifiedRelease('cashmine', f.read, 0), undefined)
  f.runs.pop()
  assert.equal(await verifiedRelease('cashmine', f.read, 0), undefined)
  await assert.rejects(verifiedRelease('cashmine', async () => ({}), 0))
})

test('a newer run with a renamed production workflow cannot be hidden by an older success', async () => {
  const f = fixture('fillx')
  f.runs.push({
    ...f.runs[0]!,
    id: 32,
    path: '.github/workflows/renamed.yml',
    created_at: '2026-12-29T10:30:00Z',
    conclusion: 'failure',
  })
  assert.equal(await verifiedRelease('fillx', f.read, 0), undefined)
})

test('GitHub reads use the supplied credential and refuse redirects, failures and missing settings', async () => {
  const read = github('cashmine', { token: 'mine' }, signal, async (input, init) => {
    const req = new Request(input, init)
    assert.equal(
      req.url,
      'https://api.github.com/repos/Cashmine-ai/cashmine/actions/runs?event=release&per_page=20',
    )
    assert.equal(req.method, 'GET')
    assert.equal(req.redirect, 'error')
    assert.equal(req.headers.get('authorization'), 'Bearer mine')
    return new Response('private response', { status: 403 })
  })
  await assert.rejects(verifiedRelease('cashmine', read, 0), /GitHub release check unavailable/)
  assert.throws(() => github('cashmine', { binary: 'gh' }, signal))
})
