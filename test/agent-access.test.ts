import assert from 'node:assert/strict'
import test from 'node:test'
import type { Bot, Workspace } from '@piteser/core'
import { liveChecks, projectScope, toolAccess } from '../apps/web/src/agent-access.ts'

function bot(id: string, name = id): Bot {
  return {
    id,
    name,
    role: 'Use AWS and GitHub',
    provider: 'cod',
    model: 'test',
    coordinator: id === 'piteser',
  }
}

function workspace(): Workspace {
  return {
    revision: 1,
    bots: [
      bot('piteser'),
      bot('cashmine-engineer', 'Renamed'),
      bot('cashmine-maintainer'),
      bot('fillx-engineer'),
      bot('custom', 'CashMine-Engineer'),
    ],
    providers: [],
    connections: [
      { id: 'github', available: true, description: 'Public issues' },
      { id: 'notion', available: false, description: 'Page titles' },
    ],
    slack: true,
    telegram: false,
    tasks: [],
    memories: [],
    approvals: [],
    threads: [],
    discussions: [],
  }
}

function agents(state: Workspace, tool: string) {
  const entry = toolAccess(state).find((item) => item.id === tool)
  assert.ok(entry)
  return entry.agents.map((agent) => agent.id)
}

test('project access follows the permanent identity and configured scopes, even after a rename', () => {
  const state = workspace()
  assert.deepEqual(agents(state, 'git'), [])
  assert.deepEqual(agents(state, 'aws'), [])
  assert.deepEqual(agents(state, 'patch'), [])
  const repo = 'Cashmine-ai/cashmine'
  const workspaces = [{ repo, sha: 'a'.repeat(40), root: '', files: ['src/app.ts', 'app.test.ts'] }]
  state.specialistScopes = {
    'cashmine-engineer': { repos: [repo], aws: true, workspaces },
    'cashmine-maintainer': { repos: [repo], aws: false },
    'fillx-engineer': { repos: [], aws: false },
    custom: { repos: [repo], aws: true, workspaces },
  }
  assert.equal(projectScope(state, bot('custom')), undefined)
  assert.deepEqual(agents(state, 'git'), ['cashmine-engineer', 'cashmine-maintainer'])
  assert.deepEqual(agents(state, 'aws'), ['cashmine-engineer'])
  assert.deepEqual(agents(state, 'patch'), ['cashmine-engineer'])
})

test('only Piteser can propose connected searches or use personal memory and enabled channels', () => {
  const state = workspace()
  assert.deepEqual(agents(state, 'github'), ['piteser'])
  assert.deepEqual(agents(state, 'notion'), [])
  assert.deepEqual(agents(state, 'memory'), ['piteser'])
  assert.deepEqual(agents(state, 'slack'), ['piteser'])
  assert.deepEqual(agents(state, 'telegram'), [])
  state.slack = false
  state.telegram = true
  assert.deepEqual(agents(state, 'slack'), [])
  assert.deepEqual(agents(state, 'telegram'), ['piteser'])
  assert.deepEqual(
    agents(state, 'board'),
    state.bots.map((item) => item.id),
  )
  assert.deepEqual(
    agents(state, 'tasks'),
    state.bots.map((item) => item.id),
  )
})

test('the Maintainer’s live checks stay distinct from general GitHub search and CloudWatch', () => {
  const state = workspace()
  const id = 'cashmine-maintainer'
  const scope = {
    repos: ['Cashmine-ai/cashmine'],
    aws: false,
    github: true,
    cup: true,
    privateResearch: false,
  }
  state.specialistScopes = { custom: scope, 'fillx-engineer': scope }
  assert.equal(
    toolAccess(state).some((tool) => tool.id.startsWith('cashmine-')),
    false,
  )
  state.specialistScopes[id] = scope
  assert.deepEqual(agents(state, 'github'), ['piteser'])
  assert.deepEqual(agents(state, 'aws'), [])
  assert.deepEqual(agents(state, 'cashmine-github'), [id])
  assert.deepEqual(agents(state, 'cashmine-cup'), [id])
  assert.equal(liveChecks(scope), 'CashMine on GitHub and Coinbase Cup on AWS')
  const details = () => toolAccess(state).find((item) => item.id === 'cashmine-cup')!.detail
  assert.match(details(), /Off for Slack investigations/)
  scope.privateResearch = true
  scope.github = false
  assert.match(details(), /private Slack investigations.*require your approval/)
  assert.equal(liveChecks(scope), 'Coinbase Cup on AWS')
  assert.ok(!toolAccess(state).some((tool) => tool.id === 'cashmine-github'))
  scope.cup = false
  assert.equal(liveChecks(scope), '')
  assert.ok(!toolAccess(state).some((tool) => tool.id === 'cashmine-cup'))
})

test('file input reflects the default model and the current provider status', () => {
  const state = workspace()
  state.bots[0]!.model = 'vision'
  state.providers.push({
    id: 'cod',
    label: 'Test',
    available: true,
    defaultModel: 'test',
    models: ['test', 'vision'],
    attachmentTypes: { test: [], vision: ['image/jpeg'] },
  })
  assert.deepEqual(agents(state, 'attachments'), ['piteser'])
  state.providers[0]!.available = false
  assert.deepEqual(agents(state, 'attachments'), [])
})
