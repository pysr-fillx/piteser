import assert from 'node:assert/strict'
import { createGitHubConnector } from '@piteser/github'
import { EventStore } from '../../apps/bot/src/store.ts'
import { createIngestor } from '@piteser/core'
import { scenario } from '../harness.ts'

export default scenario('github-organizations', async (sim) => {
  const store = new EventStore(sim.directory)
  const seen: string[] = []
  const reports: string[] = []
  let cycle = 0
  const connector = createGitHubConnector(
    { repositories: [], organizations: ['team', 'partner'] },
    {
      report: (line) => reports.push(line),
      get: async (path) => {
        const { pathname } = new URL(path, 'https://api.github.com')
        sim.step('GET', pathname)
        if (pathname.startsWith('/orgs/')) {
          const org = pathname.split('/')[2]!
          if (org === 'team' && cycle === 2) return new Response(null, { status: 403 })
          const name = org === 'partner' ? 'partner/static' : cycle === 0 ? 'team/old' : 'team/new'
          return Response.json([
            { id: org === 'partner' ? 9 : cycle + 1, full_name: name, default_branch: 'main' },
          ])
        }
        if (pathname.endsWith('/releases')) seen.push(pathname.split('/').slice(2, 4).join('/'))
        if (pathname.endsWith('/actions/runs')) return Response.json({ workflow_runs: [] })
        return Response.json([])
      },
    },
  )
  try {
    await connector.start(createIngestor(store.append).ingest, store.checkpoints('github'))
    await sim.advance(0)
    assert.deepEqual(seen.splice(0), ['team/old', 'partner/static'])
    cycle++
    await sim.advance(90_000)
    assert.deepEqual(seen.splice(0), ['team/new', 'partner/static'])
    cycle++
    await sim.advance(90_000)
    assert.deepEqual(seen, ['partner/static'])
    assert.equal(reports.length, 1)
    assert.match(reports[0]!, /listing failed/)
  } finally {
    await connector.stop()
    store.close()
  }
})
