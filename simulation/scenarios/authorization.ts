import assert from 'node:assert/strict'
import { createAuthorizer } from '../../packages/core/src/authorization.ts'
import type { Policy, ToolDefinition } from '@piteser/core/tools'
import { scenario } from '../harness.ts'
import { channelRun, privateRun, readerPolicy, sampleStatus } from '../tool-fixture.ts'

export default scenario('authorization', async (sim) => {
  const tool = sampleStatus(() => assert.fail()).definition
  const authorize = createAuthorizer(readerPolicy)
  assert.equal(authorize(privateRun, tool).allowed, true)
  for (const context of [
    channelRun,
    { ...privateRun, runId: '' },
    { ...privateRun, agentId: 'owner' },
    { ...privateRun, actorId: 'investigator' },
    { ...privateRun, agentId: 'other-agent' },
    { ...privateRun, actorId: 'other-user' },
  ]) {
    const decision = authorize(context, tool)
    assert.equal(decision.allowed, false)
    sim.step('restricted context', [context, decision])
  }
  const { resource } = tool
  const alternatives: ToolDefinition[] = [
    { ...tool, permission: 'github.runs.retry' },
    { ...tool, resource: { ...resource, id: 'another/api' } },
    { ...tool, resource: { ...resource, connection: { integration: 'github', id: 'other' } } },
    {
      ...tool,
      resource: { ...resource, connection: { ...resource.connection, integration: 'aws' } },
    },
  ]
  for (const target of alternatives) assert.equal(authorize(privateRun, target).allowed, false)

  const { principals, roles, bindings } = readerPolicy
  const [owner, agent] = [bindings[0]!, bindings[1]!]
  const invalid: Partial<Policy>[] = [
    { principals: [...principals, { id: 'owner', kind: 'service' }] },
    { roles: [...roles, { id: owner.roleId, permissions: [] }] },
    { bindings: [...bindings, { ...owner, roleId: 'missing' }] },
    { bindings: [...bindings, { ...owner, principalId: 'missing' }] },
    { bindings: [...bindings, { ...owner, resource: { ...resource, id: '' } }] },
  ]
  for (const change of invalid) {
    const check = createAuthorizer({ ...readerPolicy, ...change })
    assert.deepEqual(check(privateRun, tool), { allowed: false, reason: 'Invalid access policy' })
  }
  const service = { ...privateRun, actorId: 'monitor' }
  const policy: Policy = {
    ...readerPolicy,
    principals: [...principals, { id: service.actorId, kind: 'service' }],
  }
  assert.equal(createAuthorizer(policy)(service, tool).allowed, false)
  const grant = { ...owner, principalId: service.actorId }
  const actorOnly = createAuthorizer({ ...policy, bindings: [grant] })
  assert.equal(actorOnly(service, tool).allowed, false)
  const both = createAuthorizer({ ...policy, bindings: [grant, agent] })
  assert.equal(both(service, tool).allowed, true)
  sim.step('service identity', [actorOnly(service, tool), both(service, tool)])
})
