import assert from 'node:assert/strict'
import { approved } from '../../ops/releases.mts'
import { releasePoller } from '../../ops/service.mts'
import { scenario } from '../harness.ts'

export default scenario('release', async (sim) => {
  const old = 'a'.repeat(40)
  const next = 'b'.repeat(40)
  const broken = 'c'.repeat(40)
  const fixed = 'd'.repeat(40)
  let tip = old
  let live: string | undefined = old
  let checked = 0
  const promoted: string[] = []
  const run = {
    repository: { id: 1509878906 },
    head_repository: { id: 1509878906 },
    workflow_id: 466634821,
    path: '.github/workflows/ci.yml',
    event: 'push',
    head_branch: 'main',
    head_sha: old,
    status: 'completed',
    conclusion: 'success',
  }
  const poll = releasePoller(
    {
      latest: async () => tip,
      async prepare(sha) {
        checked++
        return approved(run, sha)
      },
      async prune(keep) {
        assert.equal(live, keep[0])
        promoted.push(keep[0]!)
        sim.step('kept', keep)
      },
    },
    {
      async stop() {
        live = undefined
      },
      async start(sha, previous) {
        assert.equal(live, undefined)
        sim.step('starting', { sha, previous })
        if (sha === broken) throw new Error('Listener did not become ready')
        live = sha
      },
    },
    () => live,
    (message) => sim.step(message),
  )

  const idle = await poll()
  assert.equal(checked, 0)
  const pushed = sim.now()
  tip = next
  await sim.advance(idle)
  // Success on a stale commit or on a PR cannot promote a main release.
  await sim.advance(await poll())
  run.head_sha = next
  run.event = 'pull_request'
  await sim.advance(await poll())
  run.event = 'push'
  run.status = 'in_progress'
  await sim.advance(await poll())
  assert.equal(live, old)
  assert.deepEqual(promoted, [])
  run.status = 'completed'
  await poll()
  assert.equal(live, next)
  assert.equal(sim.now() - pushed, 75_000)

  tip = run.head_sha = broken
  await poll()
  const before = checked
  await sim.advance(await poll())
  assert.equal(checked, before)
  assert.equal(live, next)
  assert.deepEqual(promoted, [next])

  tip = run.head_sha = fixed
  run.conclusion = 'failure'
  for (let i = 0; i < 12; i++) await sim.advance(await poll())
  assert.equal(await poll(), 120_000)
  assert.equal(live, next)
  run.conclusion = 'success'
  await sim.advance(120_000)
  await poll()
  assert.equal(live, fixed)
  assert.deepEqual(promoted, [next, fixed])

  // Replacing a queued build repeatedly must not exhaust the public API.
  for (let i = 0; i < 60; i++) {
    tip = i.toString(16).padStart(40, '0')
    await poll()
  }
  assert.equal(checked, 50)
  assert.equal(live, fixed)
  await sim.advance(3_600_000)
  run.head_sha = tip
  await poll()
  assert.equal(live, tip)
  assert.equal(checked, 51)
})
