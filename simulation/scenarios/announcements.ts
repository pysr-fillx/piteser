import assert from 'node:assert/strict'
import { announcementWorker, type ReleaseSource } from '@piteser/agent/announcements'
import { activityResult } from '@piteser/core/operations/activity'
import { automationsResult } from '@piteser/core/operations/automations'
import { workResult } from '@piteser/core/operations/work'
import { releaseProject, type ReleaseProject } from '@piteser/core/releases'
import { accounts, openXStore, xTarget } from '@piteser/x'
import { scenario } from '../harness.ts'

export default scenario('announcements', async (sim) => {
  const app = await sim.boot()
  const ledger = openXStore(app.directory, true)!
  const ids = { cashmine: '101', fillx: '202' }
  const tags = { cashmine: 'v2026.12.28.1', fillx: 'v0.4.85' }
  const attempts: ReleaseProject[] = []
  let cashChecks = 0
  const source: ReleaseSource = async (project) => {
    if (project === 'cashmine' && ++cashChecks === 1) throw new Error('temporary failure')
    // Colliding release IDs belong to different projects.
    return { id: 10, tag: tags[project], sha: 'a'.repeat(40), body: 'Private notes' }
  }
  function worker() {
    return announcementWorker(
      app.store,
      source,
      async (key) => 'Draft for ' + key,
      app.agent.shutdown.signal,
    )
  }
  const bindings = {
    receiptsAfter: ledger.receiptsAfter,
    target(project: ReleaseProject) {
      return xTarget(ledger, project, app.agent.shutdown.signal, async (input) => {
        const { pathname } = new URL(input instanceof Request ? input.url : input)
        if (pathname === '/2/oauth2/token') return Response.json({ access_token: 'temporary' })
        if (pathname === '/2/users/me')
          return Response.json({ data: { id: ids[project], username: accounts[project] } })
        assert.equal(pathname, '/2/tweets')
        attempts.push(project)
        if (project === 'cashmine') throw new Error('response lost')
        return Response.json({ data: { id: '999999' } }, { status: 201 })
      })
    },
  }
  const read = () =>
    app.read('work', workResult, { source: 'release', timeline: true, replyOffset: 0 })
  try {
    const poll = worker()
    await poll(bindings)
    assert.equal((await read()).matching, 0)
    for (const project of releaseProject.options) {
      ledger.connect({
        project,
        id: ids[project],
        username: accounts[project],
        clientId: 'client',
        refresh: 'private-refresh',
      })
    }
    await poll(bindings)
    await poll(bindings)
    assert.equal(cashChecks, 1)
    assert.deepEqual(attempts, ['fillx'])
    await sim.advance(120000)
    await poll(bindings)
    assert.deepEqual(attempts, ['fillx', 'cashmine'])
    const work = await read()
    assert.equal(work.replies?.total, 0)
    assert.deepEqual(
      work.items.map(({ id, status }) => [id, status]),
      [
        ['cashmine.10', 'blocked'],
        ['fillx.10', 'completed'],
      ],
    )
    for (const item of work.items) {
      const ref = { kind: item.kind, id: item.id }
      const automation = await app.read('automations', automationsResult, {
        focus: item.automation,
      })
      const activity = await app.read('activity', activityResult, { work: ref })
      assert.equal(automation.selected?.kind, 'release')
      assert.equal(automation.selected.id, item.project)
      assert.equal(automation.selected.work[0]?.id, item.id)
      assert.equal(activity.entries.length, 1)
      assert.deepEqual(activity.entries[0]?.work, ref)
      assert.equal(
        activity.entries[0]?.type,
        item.project === 'fillx' ? 'announcement.posted' : 'announcement.unknown',
      )
      assert.equal(item.events?.[0]?.type, activity.entries[0]?.type)
      assert.doesNotMatch(
        JSON.stringify([work, automation, activity]),
        /Private notes|Draft for|private-refresh|999999|temporary|response lost|aaaaaaaaaaaaaaaa/,
      )
    }
    sim.step(
      'release outcomes',
      work.items.map(({ id, status }) => [id, status]),
    )
    // Crash after claiming, before recording the result in the shared journal.
    const grant = ledger.account('fillx')!
    assert.ok(ledger.claim(grant, { id: 11, tag: 'v0.4.86', sha: 'b'.repeat(40) }, 'In flight'))
    ledger.disconnect('fillx')
    await app.restart()
    await worker()(bindings)
    const repaired = await read()
    assert.equal(repaired.matching, 3)
    assert.equal(repaired.items.find((row) => row.id === 'fillx.11')?.status, 'blocked')
    await worker()(bindings)
    assert.equal((await read()).revision, repaired.revision)
    assert.deepEqual(attempts, ['fillx', 'cashmine'])
    sim.step('replayed ledger', repaired.matching)
  } finally {
    ledger.close()
  }
})
