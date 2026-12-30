import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Agent, Store, connectors } from '@piteser/agent'
const query = 'issue & owner:me + 日本語'

// Exercise the actual Request serialization without making provider calls.
function fixture(env: NodeJS.ProcessEnv, ...responses: Response[]) {
  const requests: Request[] = []
  const services = connectors(env, async (url, init) => {
    const request = new Request(url, init)
    requests.push(request)
    assert.equal(request.redirect, 'error')
    return responses.shift() ?? assert.fail('Unexpected provider request')
  })
  return { ...services, requests }
}

test('lookups wait for approval and keep provider errors out of persisted state', async (t) => {
  const services = fixture(
    { PITESER_GITHUB_TOKEN: 'github-fixture' },
    new Response('Private provider message', { status: 403 }),
  )
  const agent = new Agent(
    new Store(':memory:'),
    { providers: () => [], generate: () => assert.fail('Unexpected model request') },
    services,
  )
  t.after(() => agent.close())
  await agent.dispatch('search', { type: 'lookup.request', service: 'github', query }, 'web')
  const approval = agent.snapshot().approvals[0]!
  assert.equal(approval.status, 'pending')
  assert.equal(services.requests.length, 0)
  const reply = await agent.dispatch(
    'accept',
    { type: 'approval.decide', id: approval.id, approve: true },
    'web',
  )
  const snapshot = agent.snapshot()
  assert.equal(services.requests.length, 1)
  assert.equal(snapshot.approvals[0]?.status, 'failed')
  assert.doesNotMatch(reply + JSON.stringify(snapshot), /github-fixture|Private provider message/)
})
